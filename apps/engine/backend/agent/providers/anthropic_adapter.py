"""Hosted Anthropic (Claude) model adapter using the installed anthropic SDK."""

from __future__ import annotations

from typing import Any, Optional

from agent.providers.base import ModelUnavailable
from agent.providers.catalog import extract_json_object


class AnthropicModel:
    def __init__(
        self,
        name: str,
        api_key: Optional[str],
        timeout_seconds: float,
        base_url: Optional[str] = None,
    ) -> None:
        if not api_key:
            raise ModelUnavailable("anthropic provider selected without an API key")
        try:
            from anthropic import AsyncAnthropic
        except Exception as error:
            raise ModelUnavailable(f"anthropic SDK unavailable: {error}") from error
        kwargs: dict[str, Any] = {"api_key": api_key, "timeout": timeout_seconds}
        if base_url and base_url.rstrip("/") != "https://api.anthropic.com":
            kwargs["base_url"] = base_url.rstrip("/")
        self._client = AsyncAnthropic(**kwargs)
        self._name = name

    async def complete_json(self, system: str, user: str, schema_name: str) -> dict[str, Any]:
        try:
            response = await self._client.messages.create(
                model=self._name,
                max_tokens=1024,
                system=f"{system}\nRespond with a single valid JSON object and nothing else.",
                messages=[{"role": "user", "content": user}],
            )
            chunks = [
                getattr(block, "text", "")
                for block in getattr(response, "content", [])
                if getattr(block, "type", None) == "text"
            ]
            return extract_json_object("\n".join(chunks))
        except ModelUnavailable:
            raise
        except Exception as error:
            raise ModelUnavailable(f"anthropic call failed: {error}") from error
