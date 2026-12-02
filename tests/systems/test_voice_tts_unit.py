"""Unit tests for TTS providers (no HTTP)."""

from __future__ import annotations

import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from voice.tts import (
    EdgeTts,
    FixtureTts,
    NullTts,
    PiperTts,
    TtsTimeout,
    TtsUnavailable,
    build_tts,
)

FIXTURE = Path(__file__).parent / "fixtures" / "tts-hello.wav"


def test_build_tts_providers(tmp_path):
    assert isinstance(build_tts(SimpleNamespace(tts_provider="none")), NullTts)
    assert isinstance(
        build_tts(SimpleNamespace(tts_provider="fixture", tts_fixture_path=FIXTURE)),
        FixtureTts,
    )
    piper = build_tts(
        SimpleNamespace(
            tts_provider="piper",
            piper_model="en_US-lessac-medium",
            piper_data_dir=tmp_path,
            piper_binary=None,
            tts_timeout_seconds=8.0,
        )
    )
    assert isinstance(piper, PiperTts)
    edge = build_tts(SimpleNamespace(tts_provider="edge", edge_voice="en-US-JennyNeural", tts_timeout_seconds=5.0))
    assert isinstance(edge, EdgeTts)
    assert edge.voice == "en-US-JennyNeural"
    assert isinstance(build_tts(SimpleNamespace(tts_provider="wat")), NullTts)


def test_null_and_fixture():
    with pytest.raises(TtsUnavailable):
        NullTts().synth("hi")
    audio = FixtureTts(FIXTURE).synth("hi")
    assert audio.media_type == "audio/wav"
    assert audio.data == FIXTURE.read_bytes()
    with pytest.raises(TtsUnavailable):
        FixtureTts(Path("/no/such/file.wav")).synth("hi")


def test_piper_builds_command_and_returns_bytes(tmp_path):
    written: dict = {}

    def fake_run(cmd, check, capture_output, timeout):
        written["cmd"] = cmd
        written["timeout"] = timeout
        # cmd is ... -f <path> -- text; write fixture bytes to that path
        out = Path(cmd[cmd.index("-f") + 1])
        out.write_bytes(FIXTURE.read_bytes())
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    piper = PiperTts(model="en_US-lessac-medium", data_dir=tmp_path, run=fake_run, timeout_seconds=3.5)
    audio = piper.synth("hello")
    assert audio.data == FIXTURE.read_bytes()
    assert audio.media_type == "audio/wav"
    cmd = written["cmd"]
    assert "-m" in cmd and "en_US-lessac-medium" in cmd
    assert "--data-dir" in cmd and str(tmp_path) in cmd
    assert cmd[-2:] == ["--", "hello"]
    assert written["timeout"] == 3.5
    # temp file cleaned up
    out = Path(cmd[cmd.index("-f") + 1])
    assert not out.exists()


def test_piper_custom_binary_and_leading_dash_text(tmp_path):
    seen = {}

    def fake_run(cmd, **_kwargs):
        seen["cmd"] = cmd
        Path(cmd[cmd.index("-f") + 1]).write_bytes(b"RIFF")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    piper = PiperTts(model="voice", binary="piper.exe", run=fake_run)
    piper.synth("-not-a-flag")
    assert seen["cmd"][0] == "piper.exe"
    assert seen["cmd"][-2:] == ["--", "-not-a-flag"]


def test_piper_errors(tmp_path):
    def missing(*_a, **_k):
        raise FileNotFoundError("nope")

    with pytest.raises(TtsUnavailable, match="binary"):
        PiperTts(model="v", run=missing).synth("x")

    def timeout(*_a, **_k):
        raise subprocess.TimeoutExpired(cmd=["piper"], timeout=1)

    with pytest.raises(TtsTimeout):
        PiperTts(model="v", run=timeout).synth("x")

    def fail(*_a, **_k):
        raise subprocess.CalledProcessError(1, ["piper"], stderr=b"bad model")

    with pytest.raises(TtsUnavailable, match="bad model"):
        PiperTts(model="v", run=fail).synth("x")

    def empty(cmd, **_k):
        Path(cmd[cmd.index("-f") + 1]).write_bytes(b"")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    with pytest.raises(TtsUnavailable, match="no audio"):
        PiperTts(model="v", run=empty).synth("x")

    with pytest.raises(TtsUnavailable, match="not configured"):
        PiperTts(model="", run=lambda *a, **k: None).synth("x")


def test_edge_tts_stubbed(monkeypatch):
    class FakeCommunicate:
        def __init__(self, text, voice):
            self.text = text
            self.voice = voice

        async def stream(self):
            yield {"type": "audio", "data": b"abc"}
            yield {"type": "WordBoundary"}
            yield {"type": "audio", "data": b"def"}

    import sys
    import types

    fake = types.ModuleType("edge_tts")
    fake.Communicate = FakeCommunicate
    monkeypatch.setitem(sys.modules, "edge_tts", fake)

    edge = EdgeTts(voice="en-US-AriaNeural")
    audio = edge.synth("hi", voice="en-US-JennyNeural")
    assert audio.data == b"abcdef"
    assert audio.media_type == "audio/mpeg"


def test_edge_tts_missing_package(monkeypatch):
    import builtins

    real_import = builtins.__import__

    def blocked(name, *args, **kwargs):
        if name == "edge_tts" or name.startswith("edge_tts."):
            raise ImportError("nope")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", blocked)
    with pytest.raises(TtsUnavailable, match="edge-tts"):
        EdgeTts().synth("hi")
