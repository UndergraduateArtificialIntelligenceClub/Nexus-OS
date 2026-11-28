from unittest.mock import AsyncMock

import pytest

from search.config import SearchWithFallback, create_service
from search.errors import RetrievalError
from search.http import ResourceResponse
from search.models import SearchErrorCode, SearchWebToolRequest
from search.providers.duckduckgo import DuckDuckGoProvider


QUERY = SearchWebToolRequest(query="boiled eggs", limit=2)
RESULTS = b"""
<div class="result"><a class="result__a" href="http://localhost/">bad</a></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Feggs">Eggs</a>
<a class="result__snippet">Recipe steps</a></div>
<div class="result"><a class="result__a" href="https://example.org/eggs">Duplicate</a></div>
<div class="result"><a class="result__a" href="https://example.net/guide">Guide</a></div>
"""


def provider(status, body=b""):
    fetcher = AsyncMock()
    fetcher.resource.return_value = ResourceResponse(status, {}, body)
    return DuckDuckGoProvider(fetcher)


async def test_blocked_search_uses_backup_preserving_sources_and_partial_results():
    primary = AsyncMock()
    primary.search.side_effect = RetrievalError(SearchErrorCode.SEARCH_BLOCKED, "Blocked")
    result = await SearchWithFallback(primary, provider(200, RESULTS), google_first=True).search(QUERY)
    assert result.query == QUERY.query
    assert [(r.url.host, r.title, r.snippet) for r in result.results] == [
        ("example.org", "Eggs", "Recipe steps"), ("example.net", "Guide", ""),
    ]
    assert result.warnings[0].code == SearchErrorCode.SEARCH_BLOCKED


@pytest.mark.parametrize(("status", "body", "code"), [
    (429, b"", SearchErrorCode.PROVIDER_RATE_LIMITED),
    (202, b"", SearchErrorCode.SEARCH_BLOCKED),
    (200, b'<form id="challenge-form"></form>', SearchErrorCode.SEARCH_BLOCKED),
    (200, b"<p>unknown layout</p>", SearchErrorCode.EXTRACTION_FAILED),
])
async def test_unsuccessful_responses(status, body, code):
    with pytest.raises(RetrievalError) as caught:
        await provider(status, body).search(QUERY)
    assert caught.value.detail.code == code


async def test_provider_classifies_transport_timeout():
    ddg = provider(200)
    ddg.fetcher.resource.side_effect = RetrievalError(SearchErrorCode.FETCH_TIMEOUT, "Timeout")
    with pytest.raises(RetrievalError) as caught:
        await ddg.search(QUERY)
    assert caught.value.detail.code == SearchErrorCode.PROVIDER_TIMEOUT
    assert caught.value.detail.retryable


async def test_empty_page_is_successful_and_does_not_trigger_fallback():
    backup = AsyncMock()
    result = await SearchWithFallback(provider(200, b'<div class="no-results">No results</div>'), backup).search(QUERY)
    assert result.results == []
    backup.search.assert_not_called()


@pytest.mark.parametrize("code", [
    SearchErrorCode.SEARCH_BLOCKED, SearchErrorCode.PROVIDER_RATE_LIMITED,
    SearchErrorCode.PROVIDER_TIMEOUT, SearchErrorCode.PROVIDER_FAILURE,
    SearchErrorCode.EXTRACTION_FAILED, SearchErrorCode.FETCH_FAILED,
])
async def test_default_live_order_and_backup(monkeypatch, code):
    from search.google import GoogleSearchAdapter

    monkeypatch.delenv("NEXUS_SEARCH_PROVIDER", raising=False)
    monkeypatch.delenv("NEXUS_GOOGLE_SEARCH_ENABLED", raising=False)
    adapter = create_service(None).search_adapter
    assert isinstance(adapter.primary, DuckDuckGoProvider)
    assert isinstance(adapter.backup, GoogleSearchAdapter) and adapter.backup.enabled
    good = await provider(200, RESULTS).search(QUERY)
    primary = AsyncMock(side_effect=[good, RetrievalError(code, "DuckDuckGo failed")])
    backup = AsyncMock(return_value=good.model_copy(deep=True))
    monkeypatch.setattr(adapter.primary, "search", primary)
    monkeypatch.setattr(adapter.backup, "search", backup)
    assert await adapter.search(QUERY) == good
    backup.assert_not_awaited()
    response = await adapter.search(QUERY)
    backup.assert_awaited_once_with(QUERY)
    assert response.warnings[0].code == code
    assert "Showing results from Google" in response.warnings[0].message


async def test_unsafe_destination_does_not_trigger_backup():
    primary, backup = AsyncMock(), AsyncMock()
    primary.search.side_effect = RetrievalError(SearchErrorCode.UNSAFE_URL, "Unsafe")
    with pytest.raises(RetrievalError):
        await SearchWithFallback(primary, backup).search(QUERY)
    backup.search.assert_not_awaited()


async def test_cursor_drains_buffer_follows_next_and_excludes_duplicates():
    ddg = provider(200)
    form = b'<form><input type="submit" value="Next"><input type="hidden" name="s" value="10"></form>'
    second = b'<div class="result"><a class="result__a" href="https://example.com/new">New</a></div>'
    ddg.fetcher.resource.side_effect = [
        ResourceResponse(200, {}, RESULTS + form),
        ResourceResponse(200, {}, RESULTS + second),
    ]
    first = await ddg.search(SearchWebToolRequest(query="eggs", limit=1))
    buffered = await ddg.search(SearchWebToolRequest(query="eggs", limit=1, cursor=first.page.next_cursor))
    assert ddg.fetcher.resource.await_count == 1
    with pytest.raises(RetrievalError):
        await ddg.search(SearchWebToolRequest(query="other", cursor=buffered.page.next_cursor))
    last = await ddg.search(SearchWebToolRequest(query="eggs", limit=5, cursor=buffered.page.next_cursor))
    assert [r.title for r in first.results + buffered.results + last.results] == ["Eggs", "Guide", "New"]
    assert not last.page.has_more
    assert "s=10" in ddg.fetcher.resource.await_args.args[0]


async def test_google_backup_continues_with_google(html_fixtures):
    from search.google import GoogleSearchAdapter
    from search.http import DownloadedPage

    primary = AsyncMock()
    primary.search.side_effect = RetrievalError(SearchErrorCode.SEARCH_BLOCKED, "Blocked")
    renderer = AsyncMock()
    url = "https://www.google.com/search?q=eggs"
    renderer.render.return_value = DownloadedPage(url, url, (html_fixtures / "google-results.html").read_bytes(), "utf-8")
    chain = SearchWithFallback(primary, GoogleSearchAdapter(renderer, enabled=True))
    first = await chain.search(SearchWebToolRequest(query="eggs", limit=2))
    last = await chain.search(SearchWebToolRequest(query="eggs", limit=2, cursor=first.page.next_cursor))
    assert len(first.results) == 2 and len(last.results) == 1 and not last.page.has_more
    assert last.results[0].url not in [r.url for r in first.results]
    primary.search.assert_awaited_once()
    renderer.render.assert_awaited_once()
