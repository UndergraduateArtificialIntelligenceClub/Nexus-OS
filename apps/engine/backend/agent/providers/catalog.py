"""OpenCode-style provider catalog & JSON extraction helpers.

Every provider entry declares its transport protocol (``none``, ``ollama``,
``anthropic``, or ``openai``), default base URL, default model, whether an API
key is required, and curated fallback model IDs when live discovery isn't
reachable.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Optional


@dataclass(frozen=True)
class ProviderSpec:
    id: str
    label: str
    protocol: str  # "none" | "ollama" | "openai" | "anthropic"
    kind: str  # "none" | "local" | "cloud"
    default_base_url: str
    default_model: str
    requires_api_key: bool
    suggested_models: tuple[str, ...] = ()


PROVIDER_CATALOG: tuple[ProviderSpec, ...] = (
    ProviderSpec(
        id="none",
        label="none (local NLU + deterministic)",
        protocol="none",
        kind="none",
        default_base_url="",
        default_model="local-nlu",
        requires_api_key=False,
    ),
    ProviderSpec(
        id="ollama",
        label="ollama (local)",
        protocol="ollama",
        kind="local",
        default_base_url="http://127.0.0.1:11434",
        default_model="llama3.1:8b",
        requires_api_key=False,
        suggested_models=("llama3.1:8b", "qwen2.5-coder:7b", "qwen2.5:7b", "mistral:7b", "gemma2:9b"),
    ),
    ProviderSpec(
        id="lmstudio",
        label="lm studio (local)",
        protocol="openai",
        kind="local",
        default_base_url="http://127.0.0.1:1234/v1",
        default_model="local-model",
        requires_api_key=False,
    ),
    ProviderSpec(
        id="llamacpp",
        label="llama.cpp server (local)",
        protocol="openai",
        kind="local",
        default_base_url="http://127.0.0.1:8080/v1",
        default_model="local-model",
        requires_api_key=False,
    ),
    ProviderSpec(
        id="vllm",
        label="vllm (local)",
        protocol="openai",
        kind="local",
        default_base_url="http://127.0.0.1:8001/v1",
        default_model="default",
        requires_api_key=False,
    ),
    ProviderSpec(
        id="openai",
        label="openai",
        protocol="openai",
        kind="cloud",
        default_base_url="https://api.openai.com/v1",
        default_model="gpt-4o-mini",
        requires_api_key=True,
        suggested_models=("gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "o4-mini"),
    ),
    ProviderSpec(
        id="anthropic",
        label="anthropic (claude)",
        protocol="anthropic",
        kind="cloud",
        default_base_url="https://api.anthropic.com",
        default_model="claude-3-5-haiku-latest",
        requires_api_key=True,
        suggested_models=("claude-3-5-haiku-latest", "claude-3-7-sonnet-latest", "claude-sonnet-4-0"),
    ),
    ProviderSpec(
        id="gemini",
        label="google gemini",
        protocol="openai",
        kind="cloud",
        default_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        default_model="gemini-2.5-flash",
        requires_api_key=True,
        suggested_models=("gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"),
    ),
    ProviderSpec(
        id="openrouter",
        label="openrouter",
        protocol="openai",
        kind="cloud",
        default_base_url="https://openrouter.ai/api/v1",
        default_model="openai/gpt-4o-mini",
        requires_api_key=True,
        suggested_models=("openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet", "google/gemini-2.5-flash"),
    ),
    ProviderSpec(
        id="groq",
        label="groq",
        protocol="openai",
        kind="cloud",
        default_base_url="https://api.groq.com/openai/v1",
        default_model="llama-3.3-70b-versatile",
        requires_api_key=True,
        suggested_models=("llama-3.3-70b-versatile", "llama-3.1-8b-instant", "qwen-qwq-32b"),
    ),
    ProviderSpec(
        id="deepseek",
        label="deepseek",
        protocol="openai",
        kind="cloud",
        default_base_url="https://api.deepseek.com/v1",
        default_model="deepseek-chat",
        requires_api_key=True,
        suggested_models=("deepseek-chat", "deepseek-reasoner"),
    ),
    ProviderSpec(
        id="mistral",
        label="mistral",
        protocol="openai",
        kind="cloud",
        default_base_url="https://api.mistral.ai/v1",
        default_model="mistral-small-latest",
        requires_api_key=True,
        suggested_models=("mistral-small-latest", "mistral-large-latest"),
    ),
    ProviderSpec(
        id="together",
        label="together ai",
        protocol="openai",
        kind="cloud",
        default_base_url="https://api.together.xyz/v1",
        default_model="meta-llama/Llama-3.3-70B-Instruct-Turbo",
        requires_api_key=True,
    ),
    ProviderSpec(
        id="xai",
        label="xai (grok)",
        protocol="openai",
        kind="cloud",
        default_base_url="https://api.x.ai/v1",
        default_model="grok-3-mini",
        requires_api_key=True,
        suggested_models=("grok-3-mini", "grok-3"),
    ),
    ProviderSpec(
        id="custom",
        label="custom openai-compatible",
        protocol="openai",
        kind="cloud",
        default_base_url="http://127.0.0.1:1234/v1",
        default_model="default",
        requires_api_key=False,
    ),
)

PROVIDER_BY_ID: dict[str, ProviderSpec] = {spec.id: spec for spec in PROVIDER_CATALOG}
PROVIDER_IDS: tuple[str, ...] = tuple(spec.id for spec in PROVIDER_CATALOG)


def get_provider_spec(provider_id: str) -> Optional[ProviderSpec]:
    return PROVIDER_BY_ID.get((provider_id or "").strip().lower())


_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL | re.IGNORECASE)


def extract_json_object(raw_text: str) -> dict[str, Any]:
    """Parse a JSON object from direct output, markdown fences, or surrounding prose."""
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("empty model response")
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass
    fenced = _FENCE_RE.search(text)
    if fenced:
        parsed = json.loads(fenced.group(1))
        if isinstance(parsed, dict):
            return parsed
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(text[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("response contained no JSON object")


def discover_models(
    provider_id: str,
    *,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    timeout_seconds: float = 4.0,
) -> list[str]:
    """Query local or OpenAI-compatible endpoints for live model IDs, with safe fallback."""
    import requests

    spec = get_provider_spec(provider_id)
    if spec is None or spec.protocol == "none":
        return []
    url = (base_url or spec.default_base_url).rstrip("/")
    if spec.protocol == "ollama":
        try:
            resp = requests.get(f"{url}/api/tags", timeout=timeout_seconds)
            resp.raise_for_status()
            models = [m["name"] for m in resp.json().get("models", []) if isinstance(m, dict) and m.get("name")]
            return models or list(spec.suggested_models)
        except Exception:
            return list(spec.suggested_models)

    if spec.protocol == "openai" and url:
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        try:
            resp = requests.get(f"{url}/models", headers=headers, timeout=timeout_seconds)
            resp.raise_for_status()
            data = resp.json().get("data", [])
            models = [m["id"] for m in data if isinstance(m, dict) and m.get("id")]
            return models[:100] if models else list(spec.suggested_models)
        except Exception:
            return list(spec.suggested_models)

    return list(spec.suggested_models)
