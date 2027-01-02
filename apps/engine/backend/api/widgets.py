"""Turns observed tool outputs into typed widgets for ``run.response``.

Input is what the execution gateway observed, never the agent's speech. An
adapter with no producer makes no widget. ``web_search_ddg`` is left out on
purpose: it is a stub that returns fake URLs.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Iterable, Optional
from urllib.parse import parse_qs, urlsplit

from pydantic import BaseModel, ValidationError

from schemas.widgets import (
    ArticleWidget,
    BriefingWidget,
    HeadingBlock,
    ImageWidget,
    ParagraphBlock,
    SearchHit,
    SearchWidget,
    VideoWidget,
    WeatherWidget,
    to_wire,
)

log = logging.getLogger(__name__)

_VIDEO_FILES = (".mp4", ".webm", ".mov")
_IMAGE_FILES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg")
_VIDEO_WORDS = {"video", "videos", "youtube", "yt", "watch", "clip", "trailer"}
_IMAGE_WORDS = {"image", "images", "photo", "photos", "picture", "pictures", "diagram", "wallpaper"}
_REPORT_WORDS = {"report", "summary", "research", "compare", "comparison", "overview"}


def widgets_from_observations(
    observations: Iterable[tuple[Optional[str], Any]],
    speech: str = "",
    evidence_refs: Iterable[str] = (),
) -> list[dict[str, Any]]:
    """Wire widgets for one run, from its ``(adapter, output)`` pairs in order.

    The newest daily briefing comes first, else the newest weather report.
    At most one article: the newest created document, else the newest fetched
    page. Every search page gets a widget; when there is no article, a page may
    also yield one inferred media widget.
    """
    outputs: dict[str, list[Any]] = {}
    for adapter, output in observations:
        if adapter and output:
            outputs.setdefault(adapter, []).append(output)

    briefings = outputs.get("python.daily_briefing", [])
    reports = outputs.get("python.weather_report", [])
    briefing = None
    if briefings:
        briefing = _build(lambda: BriefingWidget(kind="briefing", **briefings[-1]))
    if briefing is None and reports:
        briefing = _build(lambda: WeatherWidget(kind="weather", **reports[-1]))

    documents = outputs.get("python.document_create", [])
    pages = outputs.get("python.fetch_page", [])
    article = None
    if documents:
        article = _build(lambda: document_widget(documents[-1], speech, evidence_refs))
    if article is None and pages:
        article = _build(lambda: article_widget(pages[-1]))

    widgets = [briefing, article]
    for page in outputs.get("python.search_web", []):
        widgets.append(_build(lambda: search_widget(page)))
        if article is None:
            widgets.append(_build(lambda: infer_media_widget(page["query"], page["results"])))
    return [widget for widget in widgets if widget is not None]


def speech_for_widgets(widgets: Iterable[dict[str, Any]], speech: str) -> str:
    """What to say for a run: a briefing or weather widget is read out, else ``speech``."""
    for widget in widgets:
        if widget["kind"] == "briefing":
            return widget["spoken_narrative"] or speech
        if widget["kind"] == "weather":
            return (f"In {widget['location']}, it is currently "
                    f"{widget['temperature']} and {widget['condition'].lower()}.")
    return speech


def _build(producer: Callable[[], Optional[BaseModel]]) -> Optional[dict[str, Any]]:
    """A bad tool output must not stop the run from completing; it shows no widget."""
    try:
        widget = producer()
    except (AttributeError, KeyError, TypeError, ValidationError):
        log.warning("dropped malformed tool output while building a widget", exc_info=True)
        return None
    return None if widget is None else to_wire(widget)


def _paragraphs(text: str) -> list[ParagraphBlock]:
    return [ParagraphBlock(kind="paragraph", text=line) for line in text.splitlines() if line.strip()]


def search_widget(output: dict[str, Any]) -> SearchWidget:
    notice = " ".join(warning["message"] for warning in output.get("warnings", []))
    return SearchWidget(
        kind="search",
        query=output["query"],
        results=[
            SearchHit(title=hit["title"], url=hit["url"], source=hit["source_name"],
                      snippet=hit.get("snippet") or "")
            for hit in output["results"]
        ],
        cursor=output["page"].get("next_cursor"),
        **({"notice": notice} if notice else {}),
    )


def article_widget(output: dict[str, Any]) -> ArticleWidget:
    article = output["article"]
    refs = [url for url in (article.get("original_url"), article.get("final_url")) if url]
    return ArticleWidget(
        kind="article",
        title=article["title"],
        blocks=_paragraphs(article.get("text") or ""),
        evidenceRefs=list(dict.fromkeys(refs)),
    )


def document_widget(output: dict[str, Any], speech: str, evidence_refs: Iterable[str]) -> ArticleWidget:
    return ArticleWidget(
        kind="article",
        title=output["title"],
        blocks=_paragraphs(output.get("content") or "") or _paragraphs(speech),
        evidenceRefs=list(evidence_refs),
    )


def resolve_video_embed(url: str) -> Optional[str]:
    """The embeddable player URL for a YouTube or Vimeo link, else None."""
    try:
        parsed = urlsplit(url)
    except ValueError:
        return None
    host = (parsed.hostname or "").lower().removeprefix("www.")
    video_id = ""
    if host in {"youtube.com", "m.youtube.com", "music.youtube.com"}:
        if parsed.path == "/watch":
            video_id = parse_qs(parsed.query).get("v", [""])[0]
        else:
            for prefix in ("/shorts/", "/embed/", "/live/"):
                if parsed.path.startswith(prefix):
                    video_id = parsed.path[len(prefix):].split("/")[0]
    elif host == "youtu.be":
        video_id = parsed.path.lstrip("/").split("/")[0]
    elif host == "vimeo.com":
        parts = [part for part in parsed.path.split("/") if part]
        if parts and parts[0].isdigit():
            return f"https://player.vimeo.com/video/{parts[0]}"
    return f"https://www.youtube-nocookie.com/embed/{video_id}?rel=0" if video_id else None


def infer_media_widget(
    query: str, results: list[dict[str, Any]]
) -> Optional[VideoWidget | ImageWidget | ArticleWidget]:
    """Pick a video, image or report widget from the search hits and the query's words."""
    if not results:
        return None
    words = set(query.lower().split())

    for hit in results:
        url = str(hit.get("url") or "")
        embed = resolve_video_embed(url)
        if embed or (words & _VIDEO_WORDS and url.lower().endswith(_VIDEO_FILES)):
            return VideoWidget(
                kind="video", src=url, title=hit.get("title") or query,
                source=hit.get("source_name") or "",
                **({"embedUrl": embed} if embed else {}),
            )

    if words & _IMAGE_WORDS:
        for hit in results:
            url = str(hit.get("url") or "")
            if any(extension in url.lower() for extension in _IMAGE_FILES):
                return ImageWidget(kind="image", src=url, alt=hit.get("title") or query,
                                   source=hit.get("source_name") or "")

    if words & _REPORT_WORDS:
        blocks: list[HeadingBlock | ParagraphBlock] = [HeadingBlock(kind="heading", level=1, text=query)]
        for hit in results[:5]:
            blocks.append(HeadingBlock(kind="heading", level=2,
                                       text=f"{hit.get('title')} ({hit.get('source_name')})"))
            blocks.append(ParagraphBlock(kind="paragraph",
                                         text=hit.get("snippet") or str(hit.get("url") or "")))
        return ArticleWidget(kind="article", title=f"Report: {query}", blocks=blocks,
                             evidenceRefs=[str(hit["url"]) for hit in results[:5] if hit.get("url")])

    return None
