"""Tests for Issue #63: Weather tool (wttr.in) + Daily Briefing pipeline."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import httpx
import pytest

from agent.execution.adapters import ADAPTERS, AdapterContext
from agent.graphs.recipes import match_recipe
from agent.tools.registry import ToolRegistry
from config.engine_settings import EngineSettings
from schemas.contracts import RiskClass


def run(coro: Any) -> Any:
    return asyncio.run(coro)


WTTR_SAMPLE_PAYLOAD = {
    "current_condition": [
        {
            "temp_C": "12",
            "temp_F": "54",
            "FeelsLikeC": "10",
            "FeelsLikeF": "50",
            "humidity": "76",
            "windspeedKmph": "19",
            "windspeedMiles": "12",
            "weatherDesc": [{"value": "Light Rain"}],
        }
    ],
    "nearest_area": [
        {
            "areaName": [{"value": "Vancouver"}],
            "country": [{"value": "Canada"}],
        }
    ],
}


@pytest.fixture
def mock_ctx(tmp_path: Path) -> AdapterContext:
    settings = EngineSettings.for_test(tmp_path)
    return AdapterContext(repos=None, settings=settings, engine_version="0.1.0")


def test_weather_and_briefing_registered_read_only():
    registry = ToolRegistry()
    weather = registry.get("weather_report")
    briefing = registry.get("daily_briefing")
    assert weather.risk == RiskClass.read_only
    assert briefing.risk == RiskClass.read_only
    assert weather.adapter_id in ADAPTERS
    assert briefing.adapter_id in ADAPTERS


def test_weather_report_wttr_live_mocked(mock_ctx: AdapterContext, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NEXUS_WEATHER_MODE", "live")

    class FakeResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return WTTR_SAMPLE_PAYLOAD

    class FakeClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeClient":
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        async def get(self, url: str, **_kwargs: Any) -> FakeResponse:
            assert "wttr.in/Vancouver?format=j1" in url
            return FakeResponse()

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)

    res = run(ADAPTERS["python.weather_report"]({"location": "Vancouver", "units": "m"}, mock_ctx))
    assert res["location"] == "Vancouver"
    assert res["temperature"] == "12°C"
    assert res["feels_like"] == "10°C"
    assert res["condition"] == "Light Rain"
    assert res["humidity"] == "76%"
    assert res["wind"] == "19 km/h"
    assert res["source"] == "wttr.in"


def test_weather_report_imperial_fixture(mock_ctx: AdapterContext, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NEXUS_WEATHER_MODE", "fixtures")
    res = run(ADAPTERS["python.weather_report"]({"location": "Austin", "units": "u"}, mock_ctx))
    assert res["location"] == "Austin"
    assert res["temperature"].endswith("°F")
    assert res["wind"].endswith("mph")


def test_weather_report_live_error_raises(mock_ctx: AdapterContext, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NEXUS_WEATHER_MODE", "live")

    class FailingClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FailingClient":
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        async def get(self, _url: str, **_kwargs: Any) -> Any:
            raise httpx.ConnectError("offline")

    monkeypatch.setattr(httpx, "AsyncClient", FailingClient)

    with pytest.raises(RuntimeError, match="wttr.in lookup failed"):
        run(ADAPTERS["python.weather_report"]({"location": "Vancouver", "units": "m"}, mock_ctx))


def test_daily_briefing_with_fixtures_and_seeded_calendar(engine, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NEXUS_WEATHER_MODE", "fixtures")
    engine.repos.memories.create(
        memory_id="memory:cal:1",
        tier="M3",
        kind="fact",
        content="10:00 AM Standup with Nexus team",
        title="calendar: Team Standup",
        provenance_refs=["seed:test"],
        confidence=0.95,
        sensitivity="normal",
    )
    ctx = AdapterContext(repos=engine.repos, settings=engine.settings, engine_version="0.1.0")
    res = run(ADAPTERS["python.daily_briefing"]({"location": "Vancouver", "units": "m"}, ctx))

    assert res["weather"]["available"] is True
    assert res["weather"]["location"] == "Vancouver"
    assert res["calendar"]["available"] is True
    assert len(res["calendar"]["events"]) == 1
    assert res["mail"]["available"] is False
    assert "Good morning." in res["spoken_narrative"]
    assert "Vancouver" in res["spoken_narrative"]
    assert "calendar item" in res["spoken_narrative"]
    assert "wttr.in" in res["sources"]
    assert "calendar" in res["sources"]


def test_daily_briefing_partial_when_weather_unavailable(mock_ctx: AdapterContext, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NEXUS_WEATHER_MODE", "live")

    class FailingClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FailingClient":
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        async def get(self, _url: str, **_kwargs: Any) -> Any:
            raise httpx.ConnectError("offline")

    monkeypatch.setattr(httpx, "AsyncClient", FailingClient)

    res = run(ADAPTERS["python.daily_briefing"]({"location": "auto", "units": "m"}, mock_ctx))
    assert res["weather"]["available"] is False
    assert "Weather is currently unavailable." in res["spoken_narrative"]
    assert "Weather: unavailable" in res["summary"]


def test_recipes_match_weather_and_briefing(engine):
    w_match = match_recipe("what's the weather in Vancouver?", engine.settings)
    assert w_match is not None
    assert w_match.tool_id == "weather_report"
    assert w_match.args["location"] == "Vancouver"

    b_match = match_recipe("give me my morning brief", engine.settings)
    assert b_match is not None
    assert b_match.tool_id == "daily_briefing"


def test_run_manager_emits_briefing_widget_and_speech(engine, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NEXUS_WEATHER_MODE", "fixtures")
    from api.agents import AgentRoster
    from api.events import Source
    from api.hub import SessionHub
    from api.runs import RunManager

    hub = SessionHub()
    roster = AgentRoster(hub)
    runs = RunManager(engine, hub, roster)

    async def exercise() -> dict[str, Any]:
        record = runs.start(
            session_id="11111111-1111-1111-1111-111111111111",
            text="give me my morning brief",
            source=Source.voice,
        )
        for _ in range(100):
            if record.status in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(0.05)
        return record.response

    response = run(exercise())
    assert response is not None
    assert "Good morning." in response["speech"]
    assert len(response["widgets"]) == 1
    assert response["widgets"][0]["kind"] == "briefing"
    assert response["widgets"][0]["weather"]["available"] is True
