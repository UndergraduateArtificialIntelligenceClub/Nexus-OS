"""Tests for scripts/voice-bench/loop.py against a live local engine."""

from __future__ import annotations

import importlib.util
import socket
import threading
import time
from pathlib import Path

import pytest
import uvicorn
from fastapi import FastAPI

from api import ApiRuntime, create_v1_router, install_error_handlers
from config.engine_settings import EngineSettings
from voice.tts import NullTts, TtsAudio

FIXTURE = Path(__file__).parent / "fixtures" / "tts-hello.wav"
LOOP = Path(__file__).resolve().parents[2] / "scripts" / "voice-bench" / "loop.py"


class FakeTts:
    def synth(self, text: str, voice=None) -> TtsAudio:
        return TtsAudio(FIXTURE.read_bytes(), "audio/wav")


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _load_loop():
    spec = importlib.util.spec_from_file_location("voice_loop_script", LOOP)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def engine_url(tmp_path):
    runtime = ApiRuntime.build(EngineSettings.for_test(tmp_path, tts_provider="none", ui_ack_timeout_seconds=0.2))
    runtime.tts = FakeTts()
    app = FastAPI()
    app.include_router(create_v1_router(lambda: runtime))
    install_error_handlers(app)
    port = _free_port()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 5
    while time.time() < deadline and not server.started:
        time.sleep(0.05)
    assert server.started
    try:
        yield f"http://127.0.0.1:{port}", runtime
    finally:
        server.should_exit = True
        thread.join(timeout=5)
        runtime.engine.close()


def test_loop_script_writes_wav_and_timings(engine_url, tmp_path):
    base, _runtime = engine_url
    mod = _load_loop()
    out = tmp_path / "out.wav"
    row = mod._run_once(base, "run system diagnostics", out, play=False)
    assert row["ok"] is True, row
    assert out.is_file() and out.stat().st_size > 0
    assert row["run_ms"] >= 0 and row["synth_ms"] >= 0 and row["first_audio_ms"] >= 0


def test_loop_script_tts_unavailable(engine_url, tmp_path):
    base, runtime = engine_url
    runtime.tts = NullTts()
    mod = _load_loop()
    row = mod._run_once(base, "run system diagnostics", None, play=False)
    assert row["ok"] is False
    assert "tts" in str(row.get("error", "")).lower()
