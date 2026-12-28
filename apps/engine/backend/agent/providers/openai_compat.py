"""Opt-in hosted adapter: any OpenAI-compatible chat completion endpoint.

Local-first first (doc 04 rule 11): this path requires an explicit provider
setting plus an API key; it exists so hosted models are an adapter, not a
dependency of every install.
"""

from __future__ import annotations

from typing import Any, Optional

from agent.providers.base import ModelUnavailable
from agent.providers.catalog import extract_json_object


class OpenAICompatModel:
    def __init__(
        self,
        name: str,
        base_url: Optional[str],
        api_key: Optional[str],
        timeout_seconds: float,
        *,
        require_api_key: bool = True,
    ) -> None:
        if require_api_key and not api_key:
            raise ModelUnavailable("provider selected without NEXUS_MODEL_API_KEY")
        try:
            from openai import AsyncOpenAI
        except Exception as error:  # SDK not installed / broken environment
            raise ModelUnavailable(f"openai SDK unavailable: {error}") from error
        self._client = AsyncOpenAI(
            api_key=api_key or "local-no-key",
            base_url=base_url or None,
            timeout=timeout_seconds,
        )
        self._name = name

    async def complete_json(self, system: str, user: str, schema_name: str) -> dict[str, Any]:
        messages = [
            {"role": "system", "content": f"{system}\nRespond with valid JSON only."},
            {"role": "user", "content": user},
        ]
        try:
            try:
                response = await self._client.chat.completions.create(
                    model=self._name,
                    response_format={"type": "json_object"},
                    messages=messages,
                )
            except Exception:
                # Some OpenAI-compatible servers and models reject response_format; retry plain.
                response = await self._client.chat.completions.create(
                    model=self._name,
                    messages=messages,
                )
            content = response.choices[0].message.content or ""
            return extract_json_object(content)
        except ModelUnavailable:
            raise
        except Exception as error:
            raise ModelUnavailable(f"openai-compatible call failed: {error}") from error
