"""Split ranked provider pages into user-sized batches without reissuing a search."""

from collections import OrderedDict
from dataclasses import dataclass
from uuid import uuid4

from search.errors import RetrievalError
from search.models import SearchErrorCode, WebSearchResult
from search.providers.base import ProviderPage


@dataclass(frozen=True)
class Continuation:
    key: tuple
    remaining: tuple[WebSearchResult, ...]
    params: dict[str, str]
    seen: frozenset[str]
    offset: int


class RankedPages:
    def __init__(self, name: str, offset_param: str):
        self.name = name
        self.offset_param = offset_param
        self.cursors: OrderedDict[str, Continuation] = OrderedDict()

    async def page(self, key, limit, cursor, fetch):
        state = self.cursors.get(cursor) if cursor else None
        if cursor and (state is None or state.key != key):
            raise RetrievalError(SearchErrorCode.INVALID_REQUEST, "Search expired. Run the search again.")
        batch = list(state.remaining) if state else []
        seen = set(state.seen) if state else set()
        params = state.params if state else {}
        offset = state.offset if state else 0
        first = state is None
        while len(batch) < limit and (first or params):
            first = False
            rows, params = await fetch(params)
            for row in rows:
                url = str(row.url)
                if url not in seen:
                    batch.append(row)
                    seen.add(url)
            next_offset = params.get(self.offset_param, "")
            if not next_offset.isdecimal() or len(next_offset) > 9 or int(next_offset) <= offset:
                params = {}
            else:
                offset = int(next_offset)

        remaining = tuple(batch[limit:])
        token = None
        if remaining or params:
            token = f"{self.name}:{uuid4().hex}"
            self.cursors[token] = Continuation(key, remaining, params, frozenset(seen), offset)
            if len(self.cursors) > 128:
                self.cursors.popitem(last=False)
        return ProviderPage(tuple(batch[:limit]), next_cursor=token, has_more=bool(token))
