"""Web results from DuckDuckGo's HTML search, using the public-only transport."""

import hashlib
from time import monotonic
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
from uuid import uuid4

from lxml import etree, html
from pydantic import ValidationError

from search.errors import RetrievalError
from search.http import PublicHttpFetcher
from search.models import (
    SafeSearchMode, SearchErrorCode, SearchWebToolRequest, SearchWebToolResponse,
    WebSearchRequest, WebSearchResult,
)
from search.network import public_url
from search.providers.pagination import RankedPages
from search.providers.base import ProviderPage, SearchProvider

_ENDPOINT = "https://html.duckduckgo.com/html/"
_SAFE = {SafeSearchMode.STRICT: "1", SafeSearchMode.MODERATE: "-1", SafeSearchMode.OFF: "-2"}


def _text(element):
    return " ".join(element.text_content().split())


def _parse(body: bytes):
    try:
        tree = html.fromstring(body, parser=html.HTMLParser(no_network=True, encoding="utf-8"))
    except (ValueError, etree.ParserError):
        raise RetrievalError(SearchErrorCode.EXTRACTION_FAILED, "Invalid DuckDuckGo response.") from None
    if tree.xpath('//*[@id="challenge-form" or @id="anomaly-modal"]'):
        raise RetrievalError(SearchErrorCode.SEARCH_BLOCKED, "DuckDuckGo requires an access challenge.")
    results = []
    seen = set()
    for row in tree.find_class("result"):
        if "result--ad" in row.classes:
            continue
        anchors = row.find_class("result__a")
        if not anchors or not _text(anchors[0]):
            continue
        href = anchors[0].get("href", "")
        try:
            link = urlsplit(urljoin(_ENDPOINT, href))
            if link.hostname in {"duckduckgo.com", "html.duckduckgo.com"}:
                href = parse_qs(link.query).get("uddg", [""])[0]
            destination = public_url(href)
            url = str(destination)
            if url in seen:
                continue
            snippets = row.find_class("result__snippet")
            hit = WebSearchResult(
                id="web_" + hashlib.sha256(url.encode()).hexdigest()[:16],
                kind="web", url=url, title=_text(anchors[0])[:500],
                source_name=destination.raw_host, snippet=_text(snippets[0])[:2000] if snippets else "",
            )
        except (RetrievalError, ValueError, ValidationError):
            continue
        seen.add(url)
        results.append(hit)
    if not results and not tree.find_class("no-results"):
        raise RetrievalError(SearchErrorCode.EXTRACTION_FAILED, "No recognizable DuckDuckGo results.")
    params = {}
    for form in tree.xpath('//form[.//input[@name="s"]]'):
        if any(i.get("value", "").lower() == "next" for i in form.xpath('.//input[@type="submit"]')):
            params = {i.get("name"): i.get("value", "") for i in form.xpath('.//input[@type="hidden"]')
                      if i.get("name") in {"s", "v", "o", "dc", "api", "vqd", "nextParams"}}
            break
    return results, params


class DuckDuckGoProvider(SearchProvider):
    name = "duckduckgo"

    def __init__(self, fetcher: PublicHttpFetcher):
        self.fetcher = fetcher
        self.pages = RankedPages("duckduckgo", "s")

    async def search_web(self, request: WebSearchRequest) -> ProviderPage[WebSearchResult]:
        key = (request.query, request.locale, request.safe_search)

        async def fetch(params):
            query = {**params, "q": request.query, "kp": _SAFE[request.safe_search]}
            if request.locale:
                query["kl"] = request.locale.lower()
            return await self._fetch(query)

        return await self.pages.page(key, request.limit, request.cursor, fetch)

    async def _fetch(self, params):
        try:
            response = await self.fetcher.resource(_ENDPOINT + "?" + urlencode(params))
        except RetrievalError as error:
            if error.detail.code != SearchErrorCode.FETCH_TIMEOUT:
                raise
            raise RetrievalError(SearchErrorCode.PROVIDER_TIMEOUT, "DuckDuckGo timed out.", retryable=True) from error
        if response.status == 429:
            raise RetrievalError(SearchErrorCode.PROVIDER_RATE_LIMITED, "DuckDuckGo rate limit reached.", retryable=True)
        if response.status in {202, 401, 403}:
            raise RetrievalError(SearchErrorCode.SEARCH_BLOCKED, "DuckDuckGo blocked the search.")
        if response.status != 200:
            raise RetrievalError(SearchErrorCode.PROVIDER_FAILURE, "DuckDuckGo search failed.", retryable=response.status >= 500)
        return _parse(response.body)

    async def search_images(self, request):
        raise RetrievalError(SearchErrorCode.PROVIDER_NOT_CONFIGURED, "DuckDuckGo image search is unavailable.")

    async def search_videos(self, request):
        raise RetrievalError(SearchErrorCode.PROVIDER_NOT_CONFIGURED, "DuckDuckGo video search is unavailable.")

    async def search(self, request: SearchWebToolRequest) -> SearchWebToolResponse:
        started = monotonic()
        page = await self.search_web(WebSearchRequest(**request.model_dump(), safe_search=SafeSearchMode.STRICT))
        return SearchWebToolResponse(
            request_id=uuid4().hex, query=request.query, results=list(page.results),
            warnings=[], duration_ms=int((monotonic() - started) * 1000), page={"has_more": page.has_more, "next_cursor": page.next_cursor},
        )
