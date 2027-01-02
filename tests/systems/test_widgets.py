"""Widget contract (#42): the shell's runWidgets.test.ts checks the same fixture."""

import asyncio
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from api.widgets import speech_for_widgets, widgets_from_observations
from schemas.widgets import WIDGET_ADAPTER, to_wire

FIXTURE = Path(__file__).resolve().parents[2] / "modules/ipc/fixtures/widgets.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))

ARTICLE = {"article": {"title": "T", "text": "One\n\nTwo\n",
                       "original_url": "https://a.example", "final_url": "https://a.example"}}
DOCUMENT = {"artifact_id": "artifact:1", "path": "/x.md", "title": "Report", "content": "Body"}


def search(query="desktop agents", url="https://example.com/a", warnings=()):
    return {"query": query, "warnings": [{"message": text} for text in warnings],
            "page": {"next_cursor": None},
            "results": [{"title": "Hit", "url": url, "source_name": "Example", "snippet": None}]}


def build(*observations, **kwargs):
    """Every widget the engine makes must satisfy the shared contract as sent."""
    widgets = widgets_from_observations(observations, **kwargs)
    for widget in widgets:
        assert to_wire(WIDGET_ADAPTER.validate_python(widget)) == widget
    return widgets


@pytest.mark.parametrize("payload", CASES["valid"], ids=lambda p: p["kind"])
def test_valid_widgets_round_trip(payload):
    assert to_wire(WIDGET_ADAPTER.validate_python(payload)) == payload


@pytest.mark.parametrize("payload", CASES["invalid"], ids=json.dumps)
def test_invalid_widgets_are_rejected(payload):
    with pytest.raises(ValidationError):
        WIDGET_ADAPTER.validate_python(payload)


def test_search_output_becomes_a_search_widget():
    hit = {"title": "Hit", "url": "https://example.com/a", "source": "Example", "snippet": ""}
    base = {"kind": "search", "query": "desktop agents", "results": [hit], "cursor": None}
    assert build(("python.search_web", search())) == [base]
    assert build(("python.search_web", search(warnings=["Slow.", "Partial."]))) == [
        {**base, "notice": "Slow. Partial."}]


def test_fetch_output_becomes_an_article():
    assert build(("python.fetch_page", ARTICLE)) == [{
        "kind": "article", "title": "T",
        "blocks": [{"kind": "paragraph", "text": "One"}, {"kind": "paragraph", "text": "Two"}],
        "evidenceRefs": ["https://a.example"],
    }]


def test_created_document_wins_over_fetched_pages():
    widget, = build(("python.fetch_page", ARTICLE), ("python.document_create", DOCUMENT),
                    evidence_refs=["artifact:1"])
    assert widget == {"kind": "article", "title": "Report", "evidenceRefs": ["artifact:1"],
                      "blocks": [{"kind": "paragraph", "text": "Body"}]}


@pytest.mark.parametrize("query, url, kind", [
    ("rust video", "https://example.com/talk.mp4", "video"),
    ("rust", "https://youtu.be/abc", "video"),
    ("cat pictures", "https://example.com/cat.png", "image"),
    ("compare databases", "https://example.com/db", "article"),
])
def test_search_results_can_infer_a_media_widget(query, url, kind):
    page = ("python.search_web", search(query, url))
    assert [widget["kind"] for widget in build(page)] == ["search", kind]
    # A real article takes the slot instead.
    assert [widget["kind"] for widget in build(page, ("python.fetch_page", ARTICLE))] == ["article", "search"]


def _output(kind):
    payload = next(widget for widget in CASES["valid"] if widget["kind"] == kind)
    return {key: value for key, value in payload.items() if key != "kind"}


def test_weather_and_briefing_outputs_become_widgets_and_speech():
    weather = ("python.weather_report", _output("weather"))
    briefing = ("python.daily_briefing", _output("briefing"))
    widgets = build(weather)
    assert widgets == [{"kind": "weather", **weather[1]}]
    assert speech_for_widgets(widgets, "x") == "In Vancouver, it is currently 18°C and partly cloudy."
    # The briefing already covers the weather, and comes before an article.
    widgets = build(weather, ("python.fetch_page", ARTICLE), briefing)
    assert [widget["kind"] for widget in widgets] == ["briefing", "article"]
    assert speech_for_widgets(widgets, "x") == "Good morning."
    assert speech_for_widgets(build(("python.fetch_page", ARTICLE)), "x") == "x"


@pytest.mark.parametrize("include", [True, False])
def test_real_briefing_output_fits_the_contract(include, monkeypatch):
    from agent.execution.adapters import daily_briefing
    monkeypatch.setenv("NEXUS_WEATHER_MODE", "fixtures")
    args = {f"include_{part}": include for part in ("weather", "calendar", "mail")}
    output = asyncio.run(daily_briefing(args, None))
    assert build(("python.daily_briefing", output)) == [{"kind": "briefing", **output}]


def test_adapters_without_a_producer_make_no_widget():
    assert build(("web_search_ddg", {"query": "x", "results": []}),
                 ("python.fetch_page", None), (None, {"x": 1})) == []


def test_malformed_output_is_dropped_without_losing_the_rest():
    widgets = build(("python.fetch_page", {"article": {}}), ("python.search_web", {"query": "x"}),
                    ("python.search_web", search()))
    assert [widget["kind"] for widget in widgets] == ["search"]
