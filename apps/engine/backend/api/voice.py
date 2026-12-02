"""``POST /api/v1/voice/tts`` — synthesize speech for the shell SpeechSink."""

from __future__ import annotations

import asyncio
import logging
from typing import Callable, Optional

from fastapi import APIRouter
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from api.events import api_error
from voice.tts import TtsError, TtsProvider, TtsTimeout, TtsUnavailable

logger = logging.getLogger(__name__)

MAX_TTS_CHARS = 1000


class TtsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=MAX_TTS_CHARS)
    voice: Optional[str] = Field(default=None, max_length=120)


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content=api_error(code, message))


def create_tts_routes(get_tts: Callable[[], TtsProvider]) -> APIRouter:
    """Mount under the v1 router (no prefix; parent already has ``/api/v1``)."""
    router = APIRouter()

    @router.post("/voice/tts")
    async def synthesize(body: TtsBody):
        text = body.text.strip()
        if not text:
            return _error(400, "INVALID_INPUT", "text must not be empty")
        provider = get_tts()
        try:
            audio = await asyncio.to_thread(provider.synth, text, body.voice)
        except TtsTimeout as error:
            return _error(504, "TTS_TIMEOUT", str(error))
        except TtsUnavailable as error:
            return _error(503, "TTS_UNAVAILABLE", str(error))
        except TtsError as error:
            logger.exception("TTS provider error")
            return _error(503, "TTS_UNAVAILABLE", str(error))
        except Exception:
            logger.exception("unexpected TTS failure")
            return _error(503, "TTS_UNAVAILABLE", "TTS failed unexpectedly")
        return Response(
            content=audio.data,
            media_type=audio.media_type,
            headers={"content-length": str(len(audio.data))},
        )

    return router
