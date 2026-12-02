"""Model client protocol and typed unavailability (doc 04 rule 2/9/11).

The engine treats every model as an optional collaborator whose output is
*validated decision data*:

- rule 2: deterministic code resolves everything authority-bearing; only
  reasoning/language tasks may consult a model, and their outputs must
  validate against a strict schema before use.
- rule 9: executable policy never lives in prompts; a model failure or
  hostile output can only ever push the system back to deterministic
  fallback, never to a new capability.
- rule 11: provider ``none`` (the default) leaves the whole engine
  deterministic; Ollama is the local-first call, hosted adapters are
  explicitly opt-in.
"""

from __future__ import annotations

from typing import Any, Optional, Protocol


class ModelUnavailable(RuntimeError):
    """No provider configured, call failed, or output unusable.

    Call sites are required to fall back to deterministic behavior and record
    a typed note; they must never block a request on model health.
    """


class ModelClient(Protocol):
    """Minimal seam: a question plus a schema name in, JSON data out."""

    async def complete_json(self, system: str, user: str, schema_name: str) -> dict[str, Any]:
        """Return a JSON-serializable object. Implementations must raise
        ``ModelUnavailable`` (or any exception the caller converts) when the
        provider is unreachable/returns garbage; timeouts are honored."""
        ...


def build_model_client(settings: Any) -> Optional[ModelClient]:
    """Engine wiring: ``None`` when the configured provider is ``none``.

    Supports every provider in :mod:`agent.providers.catalog` (Ollama, LM Studio,
    llama.cpp, vLLM, OpenAI, Anthropic, Gemini, OpenRouter, Groq, DeepSeek,
    Mistral, Together, xAI, and custom OpenAI-compatible endpoints).
    """
    from agent.providers.catalog import get_provider_spec

    provider = (getattr(settings, "model_provider", "none") or "none").strip().lower()
    if provider == "none":
        return None
    spec = get_provider_spec(provider)
    if spec is None:
        raise ModelUnavailable(f"unknown model provider {provider!r}")

    configured_url = (getattr(settings, "model_base_url", "") or "").strip()
    # If the user switched away from Ollama without changing the default Ollama URL,
    # resolve to the newly chosen provider's default base URL instead.
    if not configured_url or (
        spec.id != "ollama" and configured_url.rstrip("/") == "http://127.0.0.1:11434"
    ):
        base_url = spec.default_base_url
    else:
        base_url = configured_url

    model_name = (getattr(settings, "model_name", "") or "").strip() or spec.default_model
    timeout = float(getattr(settings, "model_timeout_seconds", 15.0) or 15.0)
    api_key = getattr(settings, "model_api_key", None)

    if spec.protocol == "ollama":
        from agent.providers.ollama import OllamaModel

        return OllamaModel(
            name=model_name,
            base_url=base_url or spec.default_base_url,
            timeout_seconds=timeout,
        )
    if spec.protocol == "anthropic":
        from agent.providers.anthropic_adapter import AnthropicModel

        return AnthropicModel(
            name=model_name,
            api_key=api_key,
            timeout_seconds=timeout,
            base_url=base_url,
        )
    if spec.protocol == "openai":
        from agent.providers.openai_compat import OpenAICompatModel

        return OpenAICompatModel(
            name=model_name,
            base_url=base_url or None,
            api_key=api_key,
            timeout_seconds=timeout,
            require_api_key=spec.requires_api_key,
        )
    raise ModelUnavailable(f"unknown model provider {provider!r}")
