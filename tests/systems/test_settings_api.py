"""Settings API contracts: GET/PUT /api/v1/settings, live swaps, persistence.

Mirrors ``test_tools_api.py``: a real ``ApiRuntime`` over per-test SQLite, the
shared error shape, and the restart-survival idiom (two runtimes, one database).
Retrieval-plane tests use the real ``main.app`` lifespan like
``tests/search/backend/test_retrieval_api.py``.
"""

import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import main
from api import ApiRuntime
from config.engine_settings import EngineSettings, load_settings


def _build(tmp_path) -> ApiRuntime:
    return ApiRuntime.build(EngineSettings.for_test(tmp_path, ui_ack_timeout_seconds=0.5))


def _client(runtime: ApiRuntime) -> TestClient:
    app = FastAPI()
    app.include_router(create_v1 := __import__("api").create_v1_router(lambda: runtime))
    __import__("api").install_error_handlers(app)
    return TestClient(app)


@pytest.fixture()
def runtime(tmp_path):
    rt = _build(tmp_path)
    try:
        yield rt
    finally:
        rt.engine.close()


@pytest.fixture()
def client(runtime):
    with _client(runtime) as test_client:
        yield test_client


# ---------------------------------------------------------------------------
# GET
# ---------------------------------------------------------------------------


def test_get_returns_effective_settings_with_secrets_as_flags(client):
    body = client.get("/api/v1/settings").json()["settings"]
    assert body["model_provider"] == "none"
    assert body["model_available"] is False  # provider "none" keeps it deterministic
    assert body["has_model_api_key"] is False
    assert body["retrieval_mode"] is None  # no retrieval runtime in this bare app
    assert body["has_retrieval_token"] is False
    assert "model_api_key" not in body
    assert "retrieval_api_token" not in body
    assert "notice" not in body


# ---------------------------------------------------------------------------
# PUT: engine plane
# ---------------------------------------------------------------------------


def test_put_model_settings_applies_and_persists(client, runtime, tmp_path):
    response = client.put("/api/v1/settings", json={
        "model_provider": "ollama",
        "model_name": "llama3.1:8b",
        "model_base_url": "http://127.0.0.1:11434",
        "model_api_key": "secret-key",
    })
    assert response.status_code == 200, response.text
    view = response.json()["settings"]
    assert view["model_provider"] == "ollama"
    assert view["model_available"] is True  # OllamaModel constructs without network
    assert view["has_model_api_key"] is True
    assert "secret-key" not in response.text
    assert "notice" not in view

    # The swap reached every holder, not just engine.settings.
    assert runtime.engine.supervisor._model is runtime.engine.model
    assert runtime.engine.supervisor._settings is runtime.engine.settings
    assert runtime.engine.policy._settings is runtime.engine.settings
    assert runtime.engine.adapter_context.settings is runtime.engine.settings

    # And the choice is stored for the next boot.
    with sqlite3.connect(EngineSettings.for_test(tmp_path).sqlite_file) as conn:
        rows = dict(conn.execute("SELECT key, value FROM engine_settings").fetchall())
    assert "model_provider" in rows


def test_put_openai_without_a_key_degrades_honestly(client):
    response = client.put("/api/v1/settings", json={"model_provider": "openai"})
    assert response.status_code == 200, response.text
    view = response.json()["settings"]
    assert view["model_provider"] == "openai"
    assert view["model_available"] is False
    assert "deterministic" in view["notice"]


def test_put_back_to_none_clears_the_model(client):
    assert client.put("/api/v1/settings", json={"model_provider": "ollama"}).status_code == 200
    view = client.put("/api/v1/settings", json={"model_provider": "none"}).json()["settings"]
    assert view["model_provider"] == "none"
    assert view["model_available"] is False


def test_put_artifact_root_swaps_the_approved_root_and_creates_the_folder(client, runtime, tmp_path):
    new_root = tmp_path / "shared"
    response = client.put("/api/v1/settings", json={"artifact_root": str(new_root)})
    assert response.status_code == 200, response.text
    view = response.json()["settings"]
    assert view["artifact_root"] == str(new_root)
    assert new_root.is_dir()
    assert str(new_root.resolve()) in view["approved_roots"]
    resolved = {str(p) for p in runtime.engine.settings.approved_root_paths}
    assert str(new_root.resolve()) in resolved


def test_put_approved_roots_manages_spaces_and_persists_across_restart(tmp_path):
    space_a = tmp_path / "space-a"
    space_b = tmp_path / "space-b"
    first = _build(tmp_path)
    try:
        with _client(first) as c:
            response = c.put("/api/v1/settings", json={"approved_roots": [str(space_a), str(space_b)]})
            assert response.status_code == 200, response.text
            roots = response.json()["settings"]["approved_roots"]
            assert str(space_a.resolve()) in roots
            assert str(space_b.resolve()) in roots
            assert space_a.is_dir() and space_b.is_dir()
    finally:
        first.engine.close()

    second = _build(tmp_path)
    try:
        with _client(second) as c:
            roots = c.get("/api/v1/settings").json()["settings"]["approved_roots"]
            assert str(space_a.resolve()) in roots
            assert str(space_b.resolve()) in roots
    finally:
        second.engine.close()


def test_put_policy_knobs_reach_policy_and_persist_across_restart(tmp_path):
    first = _build(tmp_path)
    try:
        with _client(first) as c:
            response = c.put("/api/v1/settings", json={
                "auto_approve_reversible_write": True,
                "approval_ttl_seconds": 600,
            })
            assert response.status_code == 200, response.text
            assert response.json()["settings"]["auto_approve_reversible_write"] is True
    finally:
        first.engine.close()

    second = _build(tmp_path)  # same database: the user's choice survives a restart
    try:
        with _client(second) as c:
            view = c.get("/api/v1/settings").json()["settings"]
            assert view["auto_approve_reversible_write"] is True
            assert view["approval_ttl_seconds"] == 600
    finally:
        second.engine.close()


# ---------------------------------------------------------------------------
# PUT: validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("body", [
    {"model_provider": "unknown-provider"},
    {"model_name": ""},
    {"model_base_url": "not-a-url"},
    {"model_timeout_seconds": 0},
    {"approval_ttl_seconds": 0},
    {"artifact_root": ""},
    {"unknown_field": 1},
])
def test_put_rejects_invalid_values_with_the_shared_error_shape(client, body):
    response = client.put("/api/v1/settings", json=body)
    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "INVALID_INPUT"


# ---------------------------------------------------------------------------
# PUT: retrieval plane
# ---------------------------------------------------------------------------


def test_put_retrieval_fields_without_a_runtime_conflicts(client):
    response = client.put("/api/v1/settings", json={"search_provider": "google"})
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "CONFLICT"
    assert "retrieval runtime" in response.json()["error"]["message"]


def test_put_token_only_change_applies_without_a_runtime(client):
    response = client.put("/api/v1/settings", json={"retrieval_api_token": "local-token"})
    assert response.status_code == 200, response.text
    view = response.json()["settings"]
    assert view["has_retrieval_token"] is True
    assert "local-token" not in response.text


def test_put_empty_token_disables_the_http_retrieval_api(client):
    assert client.put("/api/v1/settings", json={"retrieval_api_token": "t"}).status_code == 200
    view = client.put("/api/v1/settings", json={"retrieval_api_token": ""}).json()["settings"]
    assert view["has_retrieval_token"] is False


def test_put_search_provider_swaps_the_live_service(tmp_path, monkeypatch):
    """Through the real lifespan: the retrieval service is rebuilt over the
    same browser runtime and app.state reads back the new provider."""
    runtime = ApiRuntime.build(EngineSettings.for_test(tmp_path))
    monkeypatch.setattr(main, "runtime", runtime)
    monkeypatch.setenv("NEXUS_API_TOKEN", "settings-test-token")
    monkeypatch.setenv("NEXUS_RETRIEVAL_MODE", "fixtures")
    try:
        with TestClient(main.app) as client:
            before = client.get("/api/v1/settings").json()["settings"]
            assert before["retrieval_mode"] == "fixtures"

            response = client.put("/api/v1/settings", json={
                "retrieval_mode": "live",
                "search_provider": "google",
            })
            assert response.status_code == 200, response.text
            view = response.json()["settings"]
            assert view["retrieval_mode"] == "live"
            assert view["search_provider"] == "google"
            assert view["google_live_enabled"] is True

            # The agent path follows: the adapter now sees the rebuilt tools.
            assert main.app.state.retrieval_tools is main.app.state.retrieval_registry.web
            assert runtime.engine.adapter_context.web is main.app.state.retrieval_tools

            # A restart (fresh runtime, same database) keeps the choice.
            runtime.engine.close()
            rebooted = ApiRuntime.build(EngineSettings.for_test(tmp_path))
            monkeypatch.setattr(main, "runtime", rebooted)
            try:
                with TestClient(main.app) as client2:
                    after = client2.get("/api/v1/settings").json()["settings"]
                    assert after["search_provider"] == "google"
                    assert after["retrieval_mode"] == "live"
            finally:
                rebooted.engine.close()
            return
    finally:
        runtime.engine.close()


def test_boot_applies_persisted_settings_over_env_defaults(tmp_path, monkeypatch):
    """A stored model_provider beats the env var on the next boot."""
    monkeypatch.setenv("NEXUS_MODEL_PROVIDER", "none")
    first = _build(tmp_path)
    try:
        with _client(first) as c:
            assert c.put("/api/v1/settings", json={"model_provider": "ollama"}).status_code == 200
    finally:
        first.engine.close()

    second = ApiRuntime.build(EngineSettings.for_test(tmp_path))
    try:
        assert second.engine.settings.model_provider == "ollama"
        assert second.engine.model is not None
        # GET matches load_settings() freshly built elsewhere: env says none.
        assert load_settings().model_provider == "none"
    finally:
        second.engine.close()


def test_model_agnostic_providers_switch_cleanly_and_expose_catalog(client):
    catalog = client.get("/api/v1/providers").json()["providers"]
    ids = {p["id"] for p in catalog}
    assert {"none", "ollama", "lmstudio", "openai", "anthropic", "gemini", "openrouter", "groq", "deepseek", "custom"} <= ids

    # Hosted providers construct cleanly with an API key (no network call at config time).
    for provider, model in (("anthropic", "claude-3-5-haiku-latest"), ("gemini", "gemini-2.5-flash"), ("openrouter", "openai/gpt-4o-mini")):
        res = client.put("/api/v1/settings", json={"model_provider": provider, "model_name": model, "model_api_key": "test-key"})
        assert res.status_code == 200, res.text
        view = res.json()["settings"]
        assert view["model_provider"] == provider
        assert view["model_available"] is True

    # Local OpenAI-compatible servers (e.g. LM Studio) work without requiring an API key.
    res = client.put("/api/v1/settings", json={"model_provider": "lmstudio", "model_name": "qwen2.5", "model_api_key": ""})
    assert res.status_code == 200, res.text
    assert res.json()["settings"]["model_available"] is True
