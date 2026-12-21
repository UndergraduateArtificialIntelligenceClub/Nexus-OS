from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from pydantic import ValidationError

from agent.tools.registry import MediaControlInput
from agent.tools.spotify import Spotify, SpotifyError, spotify
from conftest import make_envelope


@pytest.mark.parametrize("command,action", [
    ("play Northern Lights on Spotify", "search_play"),
    ("pause spotify", "pause"),
    ("set Spotify volume to 40 percent", "volume"),
])
async def test_media_approval(engine, monkeypatch, command, action):
    control = AsyncMock()
    monkeypatch.setattr(spotify, "control", control)
    request = make_envelope(command)
    pending = await engine.handle_request(request)
    assert pending.status == "awaiting_approval"
    control.assert_not_awaited()
    result = await engine.resume_after_decision(
        pending.pending_approval["approval_id"], "approved", request.session_id)
    assert result.status == "completed"
    control.assert_awaited_once()
    assert control.await_args.kwargs["action"] == action


@pytest.mark.parametrize("args", [
    {"action": "volume"}, {"action": "volume", "value": 101},
    {"action": "search_play", "query": " "},
])
def test_invalid_args(args):
    with pytest.raises(ValidationError):
        MediaControlInput(**args)


async def test_sign_in(monkeypatch):
    client = Spotify()
    with pytest.raises(SpotifyError, match="Settings"):
        await client.control("play")
    params = parse_qs(urlparse(client.authorize("a" * 32)).query)
    assert params["code_challenge_method"] == ["S256"]
    post = AsyncMock(return_value=httpx.Response(200, json={
        "access_token": "session", "refresh_token": "refresh", "expires_in": 3600}))
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    with pytest.raises(SpotifyError):
        await client.callback("wrong", "code")
    post.assert_not_called()
    await client.callback(params["state"][0], "code")
    assert client.access == "session"
    with pytest.raises(SpotifyError):
        await client.callback(params["state"][0], "code")
    client.disconnect()
    assert not client.access and not client.refresh


async def test_search():
    client = Spotify()
    client.request = AsyncMock(return_value={"tracks": {"items": [{"uri": "spotify:track:test"}]}})
    await client.control("search_play", query="Northern Lights")
    client.request.assert_awaited_with("PUT", "/me/player/play", json={"uris": ["spotify:track:test"]})
    client.request.return_value = {"tracks": {"items": []}}
    with pytest.raises(SpotifyError, match="No matching"):
        await client.control("search_play", query="Missing")


@pytest.mark.parametrize("action,method,path", [
    ("next", "POST", "next"), ("previous", "POST", "previous"),
    ("play", "PUT", "play"), ("pause", "PUT", "pause"),
])
async def test_transport(action, method, path):
    client = Spotify()
    client.request = AsyncMock()
    await client.control(action)
    client.request.assert_awaited_once_with(method, "/me/player/" + path)


async def test_refresh_and_volume(monkeypatch):
    client = Spotify()
    client.client_id, client.access, client.refresh = "app", "expired", "original"
    post = AsyncMock(return_value=httpx.Response(200, json={
        "access_token": "new", "expires_in": 3600}))
    request = AsyncMock(side_effect=[
        httpx.Response(200, json={"device": {"volume_percent": 95}}),
        httpx.Response(204),
    ])
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    monkeypatch.setattr(httpx.AsyncClient, "request", request)
    await client.control("volume_up")
    assert client.refresh == "original"
    assert post.await_args.kwargs["data"]["grant_type"] == "refresh_token"
    request.assert_awaited_with("PUT", "https://api.spotify.com/v1/me/player/volume",
                                headers={"Authorization": "Bearer new"}, params={"volume_percent": 100})


async def test_backoff_and_expired_session(monkeypatch):
    client = Spotify()
    client.access, client.expires = "session", float("inf")
    request = AsyncMock(side_effect=[httpx.Response(429), httpx.Response(401)])
    monkeypatch.setattr(httpx.AsyncClient, "request", request)
    for _ in range(2):
        with pytest.raises(SpotifyError, match="rate limit"):
            await client.current()
    request.assert_awaited_once()
    client.retry_after = 0
    with pytest.raises(SpotifyError, match="Reconnect"):
        await client.current()
    assert not client.access


def test_settings_api(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api import spotify as routes

    service = Spotify()
    monkeypatch.setattr(routes, "spotify", service)
    app = FastAPI()
    app.include_router(routes.router)
    with TestClient(app) as api:
        assert api.get("/spotify/player").json() == {"connected": False}
        assert api.put("/spotify/connect", json={"client_id": "bad"}).status_code == 422
        auth = api.put("/spotify/connect", json={"client_id": "a" * 32}).json()
        assert auth["url"].startswith("https://accounts.spotify.com/authorize?")
        assert api.get("/spotify/callback?state=wrong").status_code == 400
        service.access = "private"
        assert api.get("/spotify/status").json() == {"connected": True}
        assert api.put("/spotify/disconnect").json() == {"connected": False}
        assert not service.access
