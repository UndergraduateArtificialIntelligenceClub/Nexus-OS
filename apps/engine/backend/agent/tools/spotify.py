"""Session-only Spotify Connect client for the local desktop engine."""
import asyncio
import base64
import hashlib
import secrets
import time
from urllib.parse import urlencode

import httpx

REDIRECT = "http://127.0.0.1:8000/api/v1/spotify/callback"
PLAYER = "/me/player"


class SpotifyError(RuntimeError):
    pass


class Spotify:
    def __init__(self):
        self.pending = None
        self.lock = asyncio.Lock()
        self.retry_after = 0
        self.disconnect()

    def disconnect(self):
        self.pending = None
        self.client_id = self.access = self.refresh = ""
        self.expires = 0
        self.before_mute = 50

    def authorize(self, client_id):
        verifier = secrets.token_urlsafe(64)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        state = secrets.token_urlsafe(32)
        self.pending = (state, verifier, client_id, time.monotonic() + 300)
        return "https://accounts.spotify.com/authorize?" + urlencode({
            "client_id": client_id, "response_type": "code", "redirect_uri": REDIRECT,
            "scope": "user-read-playback-state user-modify-playback-state",
            "state": state, "code_challenge_method": "S256",
            "code_challenge": challenge.decode().rstrip("="),
        })

    async def callback(self, state, code):
        async with self.lock:
            if not self.pending or not secrets.compare_digest(state.encode(), self.pending[0].encode()):
                raise SpotifyError("Invalid sign-in request.")
            _, verifier, client_id, deadline = self.pending
            self.pending = None
            if not code or time.monotonic() >= deadline:
                raise SpotifyError("Sign-in cancelled or expired. Retry in Settings.")
            await self._token(client_id, grant_type="authorization_code", code=code,
                              code_verifier=verifier, redirect_uri=REDIRECT)

    async def _token(self, client_id, **fields):
        async with httpx.AsyncClient(timeout=5) as client:
            response = await client.post("https://accounts.spotify.com/api/token",
                                         data={"client_id": client_id, **fields})
        if response.is_error:
            if response.status_code in (400, 401):
                self.disconnect()
            raise SpotifyError("Spotify sign-in failed. Retry in Settings.")
        data = response.json()
        self.client_id = client_id
        self.access = data["access_token"]
        self.refresh = data.get("refresh_token", fields.get("refresh_token"))
        self.expires = time.monotonic() + data["expires_in"] - 30

    async def request(self, method, path, **kwargs):
        async with self.lock:
            if not self.access:
                raise SpotifyError("Connect Spotify in Settings.")
            if time.monotonic() < self.retry_after:
                raise SpotifyError("Spotify rate limit reached. Try again later.")
            if time.monotonic() >= self.expires:
                await self._token(self.client_id, grant_type="refresh_token", refresh_token=self.refresh)
            async with httpx.AsyncClient(timeout=5) as client:
                response = await client.request(method, "https://api.spotify.com/v1" + path,
                                                headers={"Authorization": f"Bearer {self.access}"}, **kwargs)
            if response.status_code == 401:
                self.disconnect()
                raise SpotifyError("Reconnect Spotify in Settings.")
            if response.status_code == 429:
                delay = response.headers.get("retry-after", "")
                self.retry_after = time.monotonic() + (int(delay) if delay.isdecimal() else 30)
            if not response.is_success:
                raise SpotifyError({
                    403: "Check Spotify Premium and device permissions.",
                    404: "Start playback on a Spotify device first.",
                    429: "Spotify rate limit reached. Try again later.",
                }.get(response.status_code, "Spotify is unavailable."))
            return response.json() if method == "GET" and response.content else {}

    async def current(self):
        data = await self.request("GET", PLAYER)
        item = data.get("item") or {}
        return {
            "title": item.get("name", ""),
            "artist": ", ".join(a["name"] for a in item.get("artists", [])),
            "playing": data.get("is_playing", False),
            "volume": (data.get("device") or {}).get("volume_percent"),
            "url": (item.get("external_urls") or {}).get("spotify"),
        }

    async def control(self, action, value=None, query=None):
        if action == "search_play":
            results = await self.request("GET", "/search", params={"q": query, "type": "track", "limit": 1})
            items = results["tracks"]["items"]
            if not items:
                raise SpotifyError("No matching Spotify track.")
            await self.request("PUT", PLAYER + "/play", json={"uris": [items[0]["uri"]]})
        elif action in ("next", "previous"):
            await self.request("POST", PLAYER + "/" + action)
        elif action in ("play", "pause", "stop", "toggle"):
            if action == "toggle":
                action = "pause" if (await self.current())["playing"] else "play"
            await self.request("PUT", PLAYER + ("/play" if action == "play" else "/pause"))
        else:
            if action != "volume":
                volume = (await self.current())["volume"]
                if volume is None:
                    raise SpotifyError("Device volume is unavailable.")
                if action == "mute" and volume:
                    self.before_mute = volume
                value = {"mute": 0, "unmute": self.before_mute, "volume_up": min(100, volume + 10),
                         "volume_down": max(0, volume - 10)}[action]
            await self.request("PUT", PLAYER + "/volume", params={"volume_percent": value})


spotify = Spotify()
