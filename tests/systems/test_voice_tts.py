"""Route tests for ``POST /api/v1/voice/tts``."""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Optional

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import ApiRuntime, create_v1_router, install_error_handlers, install_local_cors
from config.engine_settings import EngineSettings
from voice.tts import NullTts, TtsAudio, TtsTimeout, TtsUnavailable

FIXTURE = Path(__file__).parent / "fixtures" / "tts-hello.wav"


class FakeTts:
    def __init__(self, data: bytes = b"", media_type: str = "audio/wav", delay: float = 0.0,
                 error: Optional[Exception] = None):
        self.data = data or FIXTURE.read_bytes()
        self.media_type = media_type
        self.delay = delay
        self.error = error
        self.calls: list[tuple[str, Optional[str]]] = []

    def synth(self, text: str, voice: Optional[str] = None) -> TtsAudio:
        self.calls.append((text, voice))
        if self.delay:
            time.sleep(self.delay)
        if self.error:
            raise self.error
        return TtsAudio(self.data, self.media_type)


@pytest.fixture()
def runtime(tmp_path):
    rt = ApiRuntime.build(EngineSettings.for_test(tmp_path, tts_provider="none"))
    try:
        yield rt
    finally:
        rt.engine.close()


@pytest.fixture()
def client(runtime):
    app = FastAPI()
    app.include_router(create_v1_router(lambda: runtime))
    install_error_handlers(app)
    install_local_cors(app)
    with TestClient(app) as test_client:
        yield test_client


def test_tts_returns_fixture_bytes(runtime, client):
    fake = FakeTts()
    runtime.tts = fake
    response = client.post("/api/v1/voice/tts", json={"text": "hello", "voice": "alt"})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("audio/wav")
    assert response.content == FIXTURE.read_bytes()
    assert fake.calls == [("hello", "alt")]


def test_tts_validation(client):
    assert client.post("/api/v1/voice/tts", json={"text": ""}).status_code == 400
    assert client.post("/api/v1/voice/tts", json={"text": "   "}).status_code == 400
    assert client.post("/api/v1/voice/tts", json={"text": "x" * 1001}).status_code == 400
    assert client.post("/api/v1/voice/tts", json={}).status_code == 400
    assert client.post("/api/v1/voice/tts", json={"text": 12}).status_code == 400


def test_tts_allows_1000_and_unicode(runtime, client):
    fake = FakeTts()
    runtime.tts = fake
    text = "x" * 1000
    assert client.post("/api/v1/voice/tts", json={"text": text}).status_code == 200
    assert fake.calls[-1][0] == text
    emoji = "hello 👋 café"
    assert client.post("/api/v1/voice/tts", json={"text": emoji}).status_code == 200
    assert fake.calls[-1][0] == emoji


def test_tts_unavailable_and_timeout(runtime, client):
    runtime.tts = FakeTts(error=TtsUnavailable("no model"))
    response = client.post("/api/v1/voice/tts", json={"text": "hi"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "TTS_UNAVAILABLE"

    runtime.tts = FakeTts(error=TtsTimeout("slow"))
    response = client.post("/api/v1/voice/tts", json={"text": "hi"})
    assert response.status_code == 504
    assert response.json()["error"]["code"] == "TTS_TIMEOUT"

    runtime.tts = FakeTts(error=RuntimeError("boom"))
    response = client.post("/api/v1/voice/tts", json={"text": "hi"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "TTS_UNAVAILABLE"


def test_tts_provider_none(runtime, client):
    runtime.tts = NullTts()
    response = client.post("/api/v1/voice/tts", json={"text": "hi"})
    assert response.status_code == 503


def test_tts_concurrent_requests(runtime, client):
    runtime.tts = FakeTts(delay=0.05)

    def once(_):
        return client.post("/api/v1/voice/tts", json={"text": "hi"}).status_code

    with ThreadPoolExecutor(max_workers=5) as pool:
        codes = list(pool.map(once, range(5)))
    assert codes == [200] * 5


def test_tts_cors_and_health(client):
    assert client.get("/api/v1/health").json()["status"] == "ok"
    allowed = client.options(
        "/api/v1/voice/tts",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert allowed.status_code in (200, 204)
    assert "access-control-allow-origin" in {k.lower() for k in allowed.headers.keys()}

    denied = client.options(
        "/api/v1/voice/tts",
        headers={
            "Origin": "http://evil.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    # Starlette CORSMiddleware returns 400 when origin is not allowed.
    assert denied.status_code in (400, 200, 204)
    if denied.status_code in (200, 204):
        assert "access-control-allow-origin" not in {k.lower(): v for k, v in denied.headers.items()} or \
            denied.headers.get("access-control-allow-origin") != "http://evil.example"
