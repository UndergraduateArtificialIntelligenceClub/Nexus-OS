"""Tests for lightweight local NLU decision router, provider catalog, and media routing."""

import pytest

from agent.agents.supervisor import Supervisor
from agent.graphs.recipes import match_recipe
from agent.nlu.router import LocalIntentRouter
from agent.providers.base import build_model_client
from agent.providers.catalog import extract_json_object, get_provider_spec
from api.runs import _infer_media_widget, _resolve_video_embed
from config.engine_settings import EngineSettings


def test_local_intent_router_classifies_natural_commands_offline(monkeypatch):
    monkeypatch.setenv("NEXUS_NLU_DISABLE_MODEL2VEC", "1")
    router = LocalIntentRouter()
    assert router.backend == "tfidf-fallback"

    open_res = router.classify("please launch my notes", allowed_targets={"notes", "browser", "terminal"})
    assert open_res.intent == "open_app"
    assert open_res.slots["application_id"] == "notes"

    diag_res = router.classify("how is my cpu and memory doing")
    assert diag_res.intent == "system_diagnostics"

    tidy_res = router.classify("clean up the grid please")
    assert tidy_res.intent == "tidy_desk"

    yt_res = router.classify("find a youtube video on rust async")
    assert yt_res.intent == "web_search"
    assert yt_res.slots["media_kind"] == "video"
    assert "rust async" in yt_res.slots["query"]


def test_recipes_and_supervisor_use_local_nlu(monkeypatch, tmp_path):
    monkeypatch.setenv("NEXUS_NLU_DISABLE_MODEL2VEC", "1")
    settings = EngineSettings.for_test(tmp_path, app_targets="browser,notes,terminal,files")

    match = match_recipe("pull up the terminal", settings)
    assert match is not None
    assert match.tool_id == "open_application"
    assert match.args["application_id"] == "terminal"

    intent = Supervisor.interpret_intent("look up austin weather forecast")
    assert intent.kind == "search_web"
    assert "austin weather" in intent.topic.lower()


def test_video_embed_resolution_and_smart_media_widget_inference():
    assert (
        _resolve_video_embed("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        == "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0"
    )
    assert (
        _resolve_video_embed("https://youtu.be/abcDEF12345")
        == "https://www.youtube-nocookie.com/embed/abcDEF12345?rel=0"
    )
    assert _resolve_video_embed("https://vimeo.com/123456") == "https://player.vimeo.com/video/123456"

    yt_widget = _infer_media_widget(
        "rust async video",
        [{"title": "Rust Async", "url": "https://www.youtube.com/watch?v=abcDEF123", "source_name": "youtube.com", "snippet": ""}],
    )
    assert yt_widget is not None
    assert yt_widget["kind"] == "video"
    assert yt_widget["embedUrl"] == "https://www.youtube-nocookie.com/embed/abcDEF123?rel=0"

    report_widget = _infer_media_widget(
        "compare sqlite vs postgres report",
        [{"title": "SQLite vs Postgres", "url": "https://example.com/db", "source_name": "example.com", "snippet": "Comparison summary"}],
    )
    assert report_widget is not None
    assert report_widget["kind"] == "article"
    assert report_widget["title"].startswith("Report:")


def test_provider_catalog_and_json_extraction(tmp_path):
    assert extract_json_object("```json\n{\"queries\": [\"a\"]}\n```") == {"queries": ["a"]}
    assert extract_json_object("Sure! Here is the JSON: {\"text\": \"ok\", \"evidence_refs\": []}")["text"] == "ok"

    for pid in ("anthropic", "gemini", "openrouter", "groq", "deepseek", "mistral", "together", "xai"):
        spec = get_provider_spec(pid)
        assert spec is not None
        client = build_model_client(EngineSettings.for_test(tmp_path, model_provider=pid, model_api_key="k"))
        assert client is not None

    lm_client = build_model_client(EngineSettings.for_test(tmp_path, model_provider="lmstudio", model_api_key=None))
    assert lm_client is not None
