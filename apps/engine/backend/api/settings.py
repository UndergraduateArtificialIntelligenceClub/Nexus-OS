"""Engine settings for the shell's Settings app.

``GET /api/v1/settings``  effective configuration (secrets never returned).
``PUT /api/v1/settings``  validate -> apply live -> persist -> audit -> view.

Two planes live here:

* **Engine plane** (``EngineSettings``): model provider/name/base url, artifact
  root, policy knobs. Applied through ``CoreEngine.apply_settings`` (a frozen
  dataclass swap plus re-injection into every collaborator) and persisted in
  ``engine_settings`` so a restart keeps the user's configuration.
* **Retrieval plane** (``app.state``): retrieval mode, search provider, bearer
  token. The service is rebuilt over the same long-lived Playwright runtime and
  reassigned on ``app.state``; HTTP routes read it per request and the agent
  path picks it up through ``adapter_context.web`` — the same handoff
  ``main._runtime()`` already performs on every call.

Secrets (``model_api_key``, ``retrieval_api_token``) are write-only: the view
reports only whether they are set. Both are stored in the local SQLite database
— the same trust domain as the environment variables they override.
"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from agent.providers.catalog import PROVIDER_BY_ID, PROVIDER_CATALOG, PROVIDER_IDS, discover_models
from config.engine_settings import EngineSettings

# Model seam values mirror agent/providers/catalog.py PROVIDER_CATALOG.
MODEL_PROVIDERS = PROVIDER_IDS
# Values mirror search/config.py create_service.
SEARCH_PROVIDERS = ("duckduckgo-google", "google-duckduckgo", "google", "duckduckgo")
RETRIEVAL_MODES = ("live", "fixtures")

# engine_settings rows for these keys feed create_service + the bearer token
# on boot (main.py lifespan), instead of the env defaults.
RETRIEVAL_KEYS = ("retrieval_mode", "search_provider", "google_live_enabled", "retrieval_api_token")


class SettingsError(Exception):
    """A settings change the engine honestly cannot apply."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


class UpdateSettingsBody(BaseModel):
    """Partial update: omitted fields keep their current value."""

    model_config = ConfigDict(extra="forbid")

    # Model seam.
    model_provider: Optional[str] = None
    model_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    model_base_url: Optional[str] = Field(default=None, max_length=400)
    model_timeout_seconds: Optional[float] = Field(default=None, gt=0, le=600)
    model_api_key: Optional[str] = Field(default=None, max_length=400)

    # Retrieval plane.
    retrieval_mode: Optional[Literal["live", "fixtures"]] = None
    search_provider: Optional[Literal["duckduckgo-google", "google-duckduckgo", "google", "duckduckgo"]] = None
    google_live_enabled: Optional[bool] = None
    retrieval_api_token: Optional[str] = Field(default=None, max_length=400)

    # Artifacts + policy knobs.
    artifact_root: Optional[str] = Field(default=None, min_length=1, max_length=1024)
    approved_roots: Optional[list[str]] = Field(default=None, max_length=32)
    auto_approve_reversible_write: Optional[bool] = None
    auto_approve_network_tools: Optional[bool] = None
    approval_ttl_seconds: Optional[int] = Field(default=None, ge=1, le=86400)

    @field_validator("approved_roots")
    @classmethod
    def _non_empty_roots(cls, value: Optional[list[str]]) -> Optional[list[str]]:
        if value is None:
            return None
        for entry in value:
            if not isinstance(entry, str) or not entry.strip() or len(entry) > 1024:
                raise ValueError("each approved_root must be a non-empty path")
        return value

    @field_validator("model_provider")
    @classmethod
    def _known_provider(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = value.strip().lower()
        if clean not in PROVIDER_BY_ID:
            raise ValueError(f"unsupported model_provider {value!r}")
        return clean

    @field_validator("model_base_url")
    @classmethod
    def _http_url(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and value != "" and not value.startswith(("http://", "https://")):
            raise ValueError("model_base_url must be an http(s) URL")
        return value


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------


def settings_view(engine: Any, app_state: Any) -> dict[str, Any]:
    """Effective settings, honest about which plane answered. Secrets are
    reported only as presence flags."""
    settings: EngineSettings = engine.settings
    view: dict[str, Any] = {
        "model_provider": settings.model_provider,
        "model_name": settings.model_name,
        "model_base_url": settings.model_base_url,
        "model_timeout_seconds": settings.model_timeout_seconds,
        "has_model_api_key": bool(settings.model_api_key),
        "model_available": engine.model is not None,
        "artifact_root": str(settings.artifact_root),
        "approved_roots": list(settings.approved_roots),
        "auto_approve_reversible_write": settings.auto_approve_reversible_write,
        "auto_approve_network_tools": settings.auto_approve_network_tools,
        "approval_ttl_seconds": settings.approval_ttl_seconds,
        # The retrieval plane only exists in a process that ran the lifespan.
        "retrieval_mode": getattr(app_state, "retrieval_mode", None),
        "search_provider": getattr(app_state, "search_provider", None),
        "google_live_enabled": getattr(app_state, "google_live_enabled", None),
        "has_retrieval_token": bool(getattr(app_state, "retrieval_api_token", "")),
    }
    if settings.model_provider != "none" and engine.model is None:
        view["notice"] = "model provider is set but unavailable; runs stay deterministic"
    return view


# ---------------------------------------------------------------------------
# Engine-plane application
# ---------------------------------------------------------------------------


def _resolve_root(value: str, field_name: str) -> tuple[Path, str]:
    root = Path(str(value)).expanduser()
    try:
        return root, str(root.resolve())
    except OSError as error:
        raise SettingsError(400, "INVALID_INPUT", f"{field_name} is not a usable path: {error}") from error


def _merge_approved_roots(primary: str, extra: list[str]) -> list[str]:
    seen = {primary}
    merged = [primary]
    for item in extra:
        if item not in seen:
            seen.add(item)
            merged.append(item)
    return merged


def _engine_change(engine: Any, key: str, value: Any, *, primary_root: Optional[Path] = None) -> dict[str, Any]:
    """Validate one engine-plane override and return its ``replace()`` kwargs.

    ``artifact_root`` is special: it is the first approved root, so the swap
    replaces that entry and keeps any other approved roots the operator added.
    """
    if key == "artifact_root":
        root, resolved = _resolve_root(str(value), "artifact_root")
        old = Path(engine.settings.artifact_root).resolve()
        kept = [r for r in engine.settings.approved_roots if Path(r).resolve() != old]
        return {"artifact_root": root, "approved_roots": _merge_approved_roots(resolved, kept)}
    if key == "approved_roots":
        if not isinstance(value, list):
            raise SettingsError(400, "INVALID_INPUT", "approved_roots must be a list of paths")
        active = primary_root if primary_root is not None else Path(engine.settings.artifact_root)
        _, active_resolved = _resolve_root(str(active), "artifact_root")
        resolved_extra = [_resolve_root(str(entry), "approved_roots")[1] for entry in value]
        return {"approved_roots": _merge_approved_roots(active_resolved, resolved_extra)}
    return {key: value}


def _apply_engine_overrides(engine: Any, overrides: dict[str, Any]) -> list[str]:
    """Validate + apply engine-plane overrides; returns the applied keys.

    Raises SettingsError on the first invalid value (PUT). Artifact and
    approved space directories are created when missing so writes cannot fail."""
    changes: dict[str, Any] = {}
    ordered_keys = sorted(
        overrides.keys(),
        key=lambda k: 0 if k == "artifact_root" else 1 if k == "approved_roots" else 2,
    )
    for key in ordered_keys:
        primary = changes.get("artifact_root")
        changes.update(_engine_change(engine, key, overrides[key], primary_root=primary))
    if "artifact_root" in changes:
        root: Path = changes["artifact_root"]
        try:
            root.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise SettingsError(400, "INVALID_INPUT", f"cannot create artifact root: {error}") from error
    if "approved_roots" in changes:
        for space in changes["approved_roots"]:
            try:
                Path(space).mkdir(parents=True, exist_ok=True)
            except OSError as error:
                raise SettingsError(400, "INVALID_INPUT", f"cannot create space folder: {error}") from error
    engine.apply_settings(replace(engine.settings, **changes))
    return list(overrides)


# ---------------------------------------------------------------------------
# Retrieval-plane application
# ---------------------------------------------------------------------------


def _retrieval_changes(app_state: Any, body: UpdateSettingsBody) -> dict[str, Any]:
    """Collect retrieval-plane changes; 409 when the service would need a
    rebuild but this process has no retrieval runtime. A token-only change
    applies anywhere: it is a plain ``app.state`` reassignment."""
    wanted = {
        "retrieval_mode": body.retrieval_mode,
        "search_provider": body.search_provider,
        "google_live_enabled": body.google_live_enabled,
        "retrieval_api_token": body.retrieval_api_token,
    }
    changes = {key: value for key, value in wanted.items() if value is not None}
    if not changes:
        return {}
    rebuilds_service = any(key in changes for key in ("retrieval_mode", "search_provider", "google_live_enabled"))
    if rebuilds_service and getattr(app_state, "retrieval_browser", None) is None:
        raise SettingsError(
            409, "CONFLICT",
            "retrieval runtime is not available in this process; "
            "run the engine (apps/engine/backend/main.py) to change retrieval settings",
        )
    return changes


def _apply_retrieval_changes(engine: Any, app_state: Any, changes: dict[str, Any]) -> None:
    """Reassign every handle the two consumers read. Service-rebuilding fields
    rebuild the retrieval service over the shared browser runtime: HTTP routes
    read ``app.state`` per request and the agent path picks the new tools up
    through ``adapter_context.web`` — the same handoff ``main._runtime()``
    already performs on every call."""
    if "retrieval_api_token" in changes:
        app_state.retrieval_api_token = changes["retrieval_api_token"] or ""
    rebuilds_service = any(key in changes for key in ("retrieval_mode", "search_provider", "google_live_enabled"))
    if not rebuilds_service:
        return
    mode = changes.get("retrieval_mode", getattr(app_state, "retrieval_mode", "live"))
    provider = changes.get("search_provider", getattr(app_state, "search_provider", None))
    if "google_live_enabled" in changes:
        google = changes["google_live_enabled"]
    elif "retrieval_mode" in changes and mode == "live":
        # A mode transition invalidates the derived flag: re-derive from env.
        from search.config import google_search_enabled

        google = google_search_enabled()
    else:
        google = getattr(app_state, "google_live_enabled", mode == "live")
    from search.config import create_service  # lazy: keeps settings importable without the search stack

    service = create_service(app_state.retrieval_browser, mode=mode, google_enabled=google, provider=provider)
    app_state.retrieval_mode = mode
    app_state.google_live_enabled = bool(google and mode == "live")
    if provider is not None:
        app_state.search_provider = provider
    from agent.tools import WebTools  # lazy: same reason

    registry = app_state.retrieval_registry
    registry.web = WebTools(service)
    app_state.retrieval_tools = registry.web
    engine.adapter_context.web = registry.web


# ---------------------------------------------------------------------------
# Route bodies (call from api/routes.py)
# ---------------------------------------------------------------------------


def get_settings(runtime_engine: Any, app_state: Any) -> dict[str, Any]:
    return settings_view(runtime_engine, app_state)


def update_settings(runtime_engine: Any, app_state: Any, body: UpdateSettingsBody) -> dict[str, Any]:
    """Validate -> apply live -> persist -> audit. Returns the fresh view."""
    engine_overrides = {
        key: value
        for key, value in body.model_dump(exclude_none=True).items()
        if key not in RETRIEVAL_KEYS
    }
    retrieval_changes = _retrieval_changes(app_state, body)

    applied: list[str] = []
    if engine_overrides:
        applied.extend(_apply_engine_overrides(runtime_engine, engine_overrides))
    if retrieval_changes:
        _apply_retrieval_changes(runtime_engine, app_state, retrieval_changes)
        applied.extend(retrieval_changes)

    for key in applied:
        value = retrieval_changes.get(key)
        if value is None and key in engine_overrides:
            value = engine_overrides[key]
        if key == "retrieval_api_token":
            value = value or ""  # empty string is a real state: API disabled
        runtime_engine.repos.settings_overrides.set(key, value)
    if applied:
        runtime_engine.repos.audit.append(
            "settings_changed", None, None, {"keys": sorted(applied)}
        )
    return settings_view(runtime_engine, app_state)


# ---------------------------------------------------------------------------
# Boot-time re-application
# ---------------------------------------------------------------------------


def apply_persisted_engine_settings(engine: Any) -> None:
    """Re-apply stored engine-plane overrides over the env-built defaults
    (called from ``ApiRuntime.build``). A corrupt persisted value is skipped,
    never fatal: the engine boots on the default for that key."""
    overrides = engine.repos.settings_overrides.get_all()
    keys = sorted(
        (k for k in overrides if k not in RETRIEVAL_KEYS),
        key=lambda k: 0 if k == "artifact_root" else 1 if k == "approved_roots" else 2,
    )
    for key in keys:
        try:
            _apply_engine_overrides(engine, {key: overrides[key]})
        except SettingsError:
            continue


def retrieval_overrides(engine: Any) -> dict[str, Any]:
    """Stored retrieval-plane values for the lifespan (main.py): only keys the
    user actually changed, so env vars still work as defaults."""
    overrides = engine.repos.settings_overrides.get_all()
    return {key: overrides[key] for key in RETRIEVAL_KEYS if key in overrides}


def provider_catalog() -> list[dict[str, Any]]:
    return [
        {
            "id": spec.id,
            "label": spec.label,
            "protocol": spec.protocol,
            "kind": spec.kind,
            "default_base_url": spec.default_base_url,
            "default_model": spec.default_model,
            "requires_api_key": spec.requires_api_key,
            "suggested_models": list(spec.suggested_models),
        }
        for spec in PROVIDER_CATALOG
    ]


def provider_models(engine: Any, provider_id: Optional[str] = None, base_url: Optional[str] = None) -> list[str]:
    pid = (provider_id or engine.settings.model_provider or "none").strip().lower()
    url = base_url or (engine.settings.model_base_url if pid == engine.settings.model_provider else None)
    key = engine.settings.model_api_key if pid == engine.settings.model_provider else None
    return discover_models(pid, base_url=url, api_key=key)


__all__ = [
    "RETRIEVAL_KEYS",
    "SEARCH_PROVIDERS",
    "SettingsError",
    "UpdateSettingsBody",
    "apply_persisted_engine_settings",
    "get_settings",
    "provider_catalog",
    "provider_models",
    "retrieval_overrides",
    "settings_view",
    "update_settings",
]
