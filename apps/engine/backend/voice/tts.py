"""Text-to-speech providers for ``POST /api/v1/voice/tts``.

Piper runs as a separate CLI process (GPL-3.0; never imported into the
engine binary). edge-tts is an optional lazy import written from that
library's own docs — do not port Brahma's ``_speak_edge_native``.
"""

from __future__ import annotations

import asyncio
import logging
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional, Protocol, runtime_checkable

logger = logging.getLogger(__name__)

RunSubprocess = Callable[..., subprocess.CompletedProcess[bytes]]


class TtsError(Exception):
    """Base error for TTS providers."""


class TtsUnavailable(TtsError):
    """Provider cannot synthesize (missing model/CLI/package, or ``none``)."""


class TtsTimeout(TtsError):
    """Synthesis exceeded the configured timeout."""


@dataclass(frozen=True)
class TtsAudio:
    data: bytes
    media_type: str


@runtime_checkable
class TtsProvider(Protocol):
    def synth(self, text: str, voice: Optional[str] = None) -> TtsAudio:
        """Blocking synthesize. Called from a worker thread by the route."""


class NullTts:
    """Always unavailable — used when ``NEXUS_TTS_PROVIDER=none``."""

    def synth(self, text: str, voice: Optional[str] = None) -> TtsAudio:
        raise TtsUnavailable("TTS provider is none")


class FixtureTts:
    """Return a fixed WAV file. For tests and browser E2E (no Piper install)."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    def synth(self, text: str, voice: Optional[str] = None) -> TtsAudio:
        if not self.path.is_file():
            raise TtsUnavailable(f"TTS fixture not found: {self.path}")
        return TtsAudio(self.path.read_bytes(), "audio/wav")


class PiperTts:
    """Piper CLI subprocess. Keeps GPL code out of the engine process."""

    def __init__(
        self,
        model: str,
        data_dir: Optional[Path] = None,
        binary: Optional[str] = None,
        timeout_seconds: float = 8.0,
        run: Optional[RunSubprocess] = None,
    ) -> None:
        self.model = model
        self.data_dir = Path(data_dir) if data_dir else None
        self.timeout_seconds = timeout_seconds
        self._run = run or subprocess.run
        if binary:
            self.command = [binary]
        else:
            self.command = [sys.executable, "-m", "piper"]

    def _build_cmd(self, model: str, out: Path, text: str) -> list[str]:
        cmd = [*self.command, "-m", model, "-f", str(out)]
        if self.data_dir is not None:
            cmd += ["--data-dir", str(self.data_dir)]
        # Text after ``--`` so leading dashes are not treated as flags.
        cmd += ["--", text]
        return cmd

    def synth(self, text: str, voice: Optional[str] = None) -> TtsAudio:
        model = voice or self.model
        if not model:
            raise TtsUnavailable("Piper model is not configured")
        tmp_path: Optional[Path] = None
        try:
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as handle:
                tmp_path = Path(handle.name)
            cmd = self._build_cmd(model, tmp_path, text)
            try:
                self._run(cmd, check=True, capture_output=True, timeout=self.timeout_seconds)
            except FileNotFoundError as error:
                raise TtsUnavailable(f"Piper binary not found: {self.command[0]}") from error
            except subprocess.TimeoutExpired as error:
                raise TtsTimeout(f"Piper timed out after {self.timeout_seconds}s") from error
            except subprocess.CalledProcessError as error:
                detail = (error.stderr or b"").decode("utf-8", errors="replace")[:400]
                raise TtsUnavailable(f"Piper failed: {detail or error}") from error
            if not tmp_path.is_file() or tmp_path.stat().st_size == 0:
                raise TtsUnavailable("Piper produced no audio")
            return TtsAudio(tmp_path.read_bytes(), "audio/wav")
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    logger.debug("could not delete temp wav %s", tmp_path, exc_info=True)


class EdgeTts:
    """Microsoft Edge Read Aloud via the ``edge-tts`` library (lazy import)."""

    def __init__(self, voice: str = "en-US-AriaNeural", timeout_seconds: float = 8.0) -> None:
        self.voice = voice
        self.timeout_seconds = timeout_seconds

    def synth(self, text: str, voice: Optional[str] = None) -> TtsAudio:
        try:
            import edge_tts  # type: ignore[import-not-found]
        except ImportError as error:
            raise TtsUnavailable("edge-tts is not installed; pip install -r requirements-voice.txt") from error

        chosen = voice or self.voice

        async def _gather() -> bytes:
            communicate = edge_tts.Communicate(text, chosen)
            chunks: list[bytes] = []
            async for chunk in communicate.stream():
                if chunk.get("type") == "audio":
                    chunks.append(chunk["data"])
            return b"".join(chunks)

        try:
            data = asyncio.run(asyncio.wait_for(_gather(), timeout=self.timeout_seconds))
        except asyncio.TimeoutError as error:
            raise TtsTimeout(f"edge-tts timed out after {self.timeout_seconds}s") from error
        except Exception as error:  # network / service failures
            raise TtsUnavailable(f"edge-tts failed: {error}") from error
        if not data:
            raise TtsUnavailable("edge-tts produced no audio")
        return TtsAudio(data, "audio/mpeg")


def build_tts(settings: object) -> TtsProvider:
    """Pick a provider from ``EngineSettings`` (duck-typed for tests)."""
    provider = str(getattr(settings, "tts_provider", "piper") or "piper").strip().lower()
    timeout = float(getattr(settings, "tts_timeout_seconds", 8.0))
    if provider == "none":
        return NullTts()
    if provider == "fixture":
        path = Path(getattr(settings, "tts_fixture_path", "") or "")
        return FixtureTts(path)
    if provider == "edge":
        return EdgeTts(
            voice=str(getattr(settings, "edge_voice", "en-US-AriaNeural")),
            timeout_seconds=timeout,
        )
    if provider == "piper":
        binary = getattr(settings, "piper_binary", None)
        data_dir = getattr(settings, "piper_data_dir", None)
        return PiperTts(
            model=str(getattr(settings, "piper_model", "en_US-lessac-medium")),
            data_dir=Path(data_dir) if data_dir else None,
            binary=str(binary) if binary else None,
            timeout_seconds=timeout,
        )
    logger.warning("unknown NEXUS_TTS_PROVIDER=%r; falling back to none", provider)
    return NullTts()
