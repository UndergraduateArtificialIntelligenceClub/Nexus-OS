"""Widget payloads the engine sends in ``run.response.widgets``.

Mirror of ``WidgetPayload`` in apps/shell/frontend/src/types/agentEvents.ts.
Change both together: modules/ipc/fixtures/widgets.json is checked by both
the engine (pytest) and the shell (Vitest).
"""

from __future__ import annotations

from typing import Annotated, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter


class _Widget(BaseModel):
    """Optional fields default to "" but stay off the wire until set (see ``to_wire``):
    the shell reads them as "absent or a string", so null is rejected here too."""

    model_config = ConfigDict(extra="forbid")


class HeadingBlock(_Widget):
    kind: Literal["heading"]
    level: Literal[1, 2, 3]
    text: str


class ParagraphBlock(_Widget):
    kind: Literal["paragraph"]
    text: str


class ListBlock(_Widget):
    kind: Literal["list"]
    items: list[str]


ArticleBlock = Annotated[Union[HeadingBlock, ParagraphBlock, ListBlock], Field(discriminator="kind")]


class ImageWidget(_Widget):
    kind: Literal["image"]
    src: str
    alt: str
    source: str = ""


class VideoWidget(_Widget):
    kind: Literal["video"]
    src: str
    embedUrl: str = ""
    title: str = ""
    poster: str = ""
    source: str = ""


class ArticleWidget(_Widget):
    kind: Literal["article"]
    title: str
    blocks: list[ArticleBlock]
    evidenceRefs: list[str]  # camelCase (like embedUrl) is the wire name the shell reads


class SearchHit(_Widget):
    title: str
    url: str
    snippet: str
    source: str


class SearchWidget(_Widget):
    kind: Literal["search"]
    query: str
    results: list[SearchHit]
    cursor: Optional[str] = None
    notice: str = ""


WidgetPayload = Annotated[
    Union[ImageWidget, VideoWidget, ArticleWidget, SearchWidget],
    Field(discriminator="kind"),
]
WIDGET_ADAPTER: TypeAdapter[WidgetPayload] = TypeAdapter(WidgetPayload)


def to_wire(widget: BaseModel) -> dict:
    """Optional fields that were never set are left out (TS `?:` means absent, not null)."""
    return widget.model_dump(mode="json", exclude_unset=True)
