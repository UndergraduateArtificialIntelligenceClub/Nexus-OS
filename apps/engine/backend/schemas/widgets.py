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


class WeatherWidget(_Widget):
    kind: Literal["weather"]
    location: str
    temperature: str
    condition: str
    humidity: str
    feels_like: str = ""
    wind: str = ""
    units: str = ""
    source: str = ""


class BriefingWeather(_Widget):
    available: bool
    location: str = ""
    temperature: str = ""
    feels_like: str = ""
    condition: str = ""
    humidity: str = ""
    wind: str = ""
    units: str = ""
    source: str = ""
    error: str = ""
    note: str = ""


class BriefingEvent(_Widget):
    title: str
    detail: str = ""


class BriefingCalendar(_Widget):
    available: bool
    events: list[BriefingEvent]
    note: str = ""


class BriefingMessage(_Widget):
    subject: str
    sender: str = ""


class BriefingMail(_Widget):
    available: bool
    unread_count: int
    messages: list[BriefingMessage]
    note: str = ""


class BriefingWidget(_Widget):
    kind: Literal["briefing"]
    generated_at: str
    location: str
    weather: BriefingWeather
    calendar: BriefingCalendar
    mail: BriefingMail
    summary: str
    spoken_narrative: str
    sources: list[str]


WidgetPayload = Annotated[
    Union[ImageWidget, VideoWidget, ArticleWidget, SearchWidget, WeatherWidget, BriefingWidget],
    Field(discriminator="kind"),
]
WIDGET_ADAPTER: TypeAdapter[WidgetPayload] = TypeAdapter(WidgetPayload)


def to_wire(widget: BaseModel) -> dict:
    """Optional fields that were never set are left out (TS `?:` means absent, not null)."""
    return widget.model_dump(mode="json", exclude_unset=True)
