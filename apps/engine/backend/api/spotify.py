"""Local account setup and read-only playback state. Writes go through the gateway."""
import sys

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from agent.tools.spotify import SpotifyError, spotify

router = APIRouter(prefix="/spotify")


class Connection(BaseModel):
    client_id: str = Field(pattern="^[a-zA-Z0-9]{32}$")


@router.put("/connect")
async def connect(body: Connection):
    return {"url": spotify.authorize(body.client_id)}


@router.put("/disconnect")
async def disconnect():
    async with spotify.lock:
        spotify.disconnect()
    return {"connected": False}


@router.get("/callback", response_class=PlainTextResponse)
async def callback(state: str, code: str = ""):
    try:
        await spotify.callback(state, code)
    except (SpotifyError, httpx.HTTPError, ValueError, KeyError):
        raise HTTPException(400, "Spotify sign-in failed. Try again in Settings.") from None
    return "Spotify connected. You can close this tab and return to Nexus."


@router.get("/status")
async def status():
    return {"connected": bool(spotify.access)}


@router.get("/player")
async def player():
    if not spotify.access:
        return {"connected": False, "desktop": sys.platform == "win32"}
    try:
        return {"connected": True, **await spotify.current()}
    except SpotifyError as exc:
        return {"connected": bool(spotify.access), "error": str(exc)}
    except (httpx.HTTPError, ValueError, KeyError):
        return {"connected": True, "error": "Spotify unavailable. Retrying soon."}
