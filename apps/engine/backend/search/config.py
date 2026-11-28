"""Provider selection shared by the API, agent gateway, and command-line demo."""

import asyncio
import os

from search.browser_transport import BrowserPageRenderer
from search.demo import FixtureFetcher, FixtureRetrievalService
from search.errors import RetrievalError
from search.google import GoogleSearchAdapter
from search.http import PublicHttpFetcher
from search.models import SearchErrorCode, SearchWarning
from search.providers.duckduckgo import DuckDuckGoProvider
from search.service import PageRetrievalService


_DDG_FAILURES = {
    SearchErrorCode.SEARCH_BLOCKED, SearchErrorCode.PROVIDER_RATE_LIMITED,
    SearchErrorCode.PROVIDER_TIMEOUT, SearchErrorCode.PROVIDER_FAILURE,
    SearchErrorCode.FETCH_FAILED, SearchErrorCode.EXTRACTION_FAILED,
    SearchErrorCode.UNSUPPORTED_CONTENT,
}


def google_search_enabled():
    return os.getenv("NEXUS_GOOGLE_SEARCH_ENABLED", "1") == "1"


class SearchWithFallback:
    def __init__(self, primary, backup, *, google_first=False):
        self.primary = primary
        self.backup = backup
        self.google_first = google_first

    async def search(self, request):
        if request.cursor:
            # Continue with the provider that issued the token, including after fallback.
            use_primary = request.cursor.startswith("google:") == self.google_first
            provider = self.primary if use_primary else self.backup
            return await provider.search(request)
        try:
            # Reserve time for the backup within the service's 45-second deadline.
            async with asyncio.timeout(20):
                return await self.primary.search(request)
        except TimeoutError:
            if self.google_first:
                raise
            code = SearchErrorCode.PROVIDER_TIMEOUT
        except RetrievalError as error:
            code = error.detail.code
            eligible = {SearchErrorCode.SEARCH_BLOCKED} if self.google_first else _DDG_FAILURES
            if code not in eligible:
                raise
        result = await self.backup.search(request)
        primary, backup = ("Google", "DuckDuckGo") if self.google_first else ("DuckDuckGo", "Google")
        result.warnings.append(SearchWarning(
            code=code, message=f"{primary} search failed. Showing results from {backup}.",
        ))
        return result


def create_service(browser, *, mode="live", google_enabled=None, provider=None):
    if mode not in {"live", "fixtures"}:
        raise ValueError("NEXUS_RETRIEVAL_MODE must be live or fixtures")
    if mode == "fixtures":
        fetcher = FixtureFetcher()
        renderer = BrowserPageRenderer(browser, fetcher)
        return FixtureRetrievalService(fetcher, renderer=renderer, search_adapter=GoogleSearchAdapter(renderer, enabled=True))

    fetcher = PublicHttpFetcher()
    renderer = BrowserPageRenderer(browser, fetcher)
    if google_enabled is None:
        google_enabled = google_search_enabled()
    google = GoogleSearchAdapter(renderer, enabled=google_enabled)
    duckduckgo = DuckDuckGoProvider(fetcher)
    provider = provider or os.getenv("NEXUS_SEARCH_PROVIDER", "duckduckgo-google")
    if provider == "duckduckgo-google":
        adapter = SearchWithFallback(duckduckgo, google) if google_enabled else duckduckgo
    elif provider == "google-duckduckgo":
        adapter = SearchWithFallback(google, duckduckgo, google_first=True) if google_enabled else duckduckgo
    elif provider == "google":
        adapter = google
    elif provider == "duckduckgo":
        adapter = duckduckgo
    else:
        raise ValueError("Unknown NEXUS_SEARCH_PROVIDER: use duckduckgo-google, duckduckgo, google or google-duckduckgo")
    return PageRetrievalService(fetcher, renderer=renderer, search_adapter=adapter)
