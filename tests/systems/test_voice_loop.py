"""Engine voice loop (#37): run with source=voice → run.response → /voice/tts."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Optional

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import ApiRuntime, create_v1_router, install_error_handlers
from config.engine_settings import EngineSettings
from voice.tts import NullTts, TtsAudio

FIXTURE = Path(__file__).parent / "fixtures" / "tts-hello.wav"
PHRASES = json.loads(
    (Path(__file__).resolve().parents[2] / "scripts" / "voice-bench" / "phrases.json").read_text(encoding="utf-8")
)["phrases"]
# Deterministic fast_direct phrases that do not wait on ui.command acks.
SAFE_PHRASES = [
    {"id": "diag", "text": "run system diagnostics", "reply": None},
    {"id": "p12", "text": "yes go ahead", "reply": None},
]
SESSION = "33333333-3333-3333-3333-333333333333"


class FakeTts:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def synth(self, text: str, voice: Optional[str] = None) -> TtsAudio:
        self.calls.append(text)
        return TtsAudio(FIXTURE.read_bytes(), "audio/wav")


@pytest.fixture()
def runtime(tmp_path):
    rt = ApiRuntime.build(EngineSettings.for_test(tmp_path, tts_provider="none", ui_ack_timeout_seconds=0.2))
    rt.tts = FakeTts()
    try:
        yield rt
    finally:
        rt.engine.close()


@pytest.fixture()
def client(runtime):
    app = FastAPI()
    app.include_router(create_v1_router(lambda: runtime))
    install_error_handlers(app)
    with TestClient(app) as test_client:
        yield test_client


def _drain_until(ws, predicate, limit: int = 80) -> list[dict[str, Any]]:
    """Read events; auto-ack ui.command so desktop tools don't stall the run."""
    events: list[dict[str, Any]] = []
    for _ in range(limit):
        message = ws.receive_json()
        events.append(message)
        if message["type"] == "ui.command":
            ws.send_json(
                {
                    "type": "ui.command.ack",
                    "session_id": message["session_id"],
                    "run_id": message["run_id"],
                    "ts": message["ts"],
                    "data": {"command_id": message["data"]["command_id"], "ok": True},
                }
            )
        if predicate(message):
            return events
    raise AssertionError(f"condition not met; got {[e['type'] for e in events]}")


def test_voice_run_then_tts(runtime, client):
    fake: FakeTts = runtime.tts  # type: ignore[assignment]
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        started = time.perf_counter()
        response = client.post(
            "/api/v1/agent/runs",
            json={"session_id": SESSION, "text": "run system diagnostics", "source": "voice"},
        )
        assert response.status_code == 202
        run_id = response.json()["run_id"]
        events = _drain_until(ws, lambda m: m["type"] == "run.completed" and m["run_id"] == run_id)
        states = [e["data"]["state"] for e in events if e["type"] == "agent.state"]
        assert "thinking" in states
        assert "speaking" in states
        assert states[-1] == "idle"
        speech = next(e["data"]["speech"] for e in events if e["type"] == "run.response")
        assert "diagnostics" in speech.lower()

        snap = client.get(f"/api/v1/agent/runs/{run_id}")
        assert snap.status_code == 200
        assert snap.json()["source"] == "voice"

        tts = client.post("/api/v1/voice/tts", json={"text": speech})
        assert tts.status_code == 200
        assert tts.content == FIXTURE.read_bytes()
        assert fake.calls[-1] == speech
        assert (time.perf_counter() - started) < 2.0


def test_provider_none_does_not_break_runs(runtime, client):
    runtime.tts = NullTts()
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        response = client.post(
            "/api/v1/agent/runs",
            json={"session_id": SESSION, "text": "run system diagnostics", "source": "voice"},
        )
        run_id = response.json()["run_id"]
        events = _drain_until(ws, lambda m: m["type"] == "run.completed" and m["run_id"] == run_id)
        assert any(e["type"] == "run.response" for e in events)
    assert client.post("/api/v1/voice/tts", json={"text": "hi"}).status_code == 503


@pytest.mark.parametrize("phrase", SAFE_PHRASES)
def test_safe_phrases_complete(runtime, client, phrase):
    fake: FakeTts = runtime.tts  # type: ignore[assignment]
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        response = client.post(
            "/api/v1/agent/runs",
            json={"session_id": SESSION, "text": phrase["text"], "source": "voice"},
        )
        assert response.status_code == 202
        run_id = response.json()["run_id"]
        events = _drain_until(
            ws,
            lambda m: m["type"] in {"run.response", "run.completed", "run.error", "run.interrupt"}
            and m["run_id"] == run_id,
        )
        if any(e["type"] == "run.response" for e in events):
            speech = next(e["data"]["speech"] for e in events if e["type"] == "run.response")
            assert len(speech) <= 1000
            tts = client.post("/api/v1/voice/tts", json={"text": speech})
            assert tts.status_code == 200
            assert fake.calls[-1] == speech


def test_bench_phrase_file_loads():
    assert len(PHRASES) >= 12
    assert all("text" in p and "reply" in p for p in PHRASES)
