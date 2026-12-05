"""NEXUS OS Agent Engine - FastAPI entry point.

``GET /health`` is a process health check. The legacy ``/desktop/state`` and
``/agent/invoke`` routes were removed with the old ReAct loop (issue #40).
The AI-Core surface is:

- ``POST /agent/requests``   - validate a C1 RequestEnvelope, run the main graph
- ``POST /agent/approvals/{approval_id}/decision`` - decide a pending C5 and
  resume the bounded work it was blocking

The API-flow surface (``/api/v1``: runs, WebSocket events, ui.command) is
mounted from ``api/`` - see docs/AI-Core/07-api-flow.md. All three surfaces
share one engine instance.
"""

from __future__ import annotations

import asyncio
from typing import Any
from contextlib import asynccontextmanager
import os
from pathlib import Path

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parents[3] / ".env")
except ImportError:
    pass

from fastapi import FastAPI, HTTPException
from pydantic import ValidationError
from fastapi.exceptions import RequestValidationError
from agent.tools import RetrievalToolRegistry
from search.browser import BrowserRuntime
from search.config import create_service, google_search_enabled
from search.api import router as retrieval_router, domain_error, validation_error, RetrievalRequestMiddleware
from search.errors import RetrievalError

from agent.core import CoreEngine, CoreRequestResult
from api import ApiRuntime, create_v1_router, install_error_handlers, install_local_cors
from api.settings import retrieval_overrides
from schemas.contracts import RequestEnvelope

@asynccontextmanager
async def lifespan(app: FastAPI):
    async with BrowserRuntime() as browser:
        app.state.retrieval_browser = browser
        # Stored user settings (Settings app PUT) outrank env defaults, which
        # remain the fallback for keys the user never changed.
        stored = retrieval_overrides(_runtime().engine)
        app.state.retrieval_mode = stored.get(
            "retrieval_mode", os.getenv("NEXUS_RETRIEVAL_MODE", "live")
        )
        app.state.search_provider = stored.get(
            "search_provider", os.getenv("NEXUS_SEARCH_PROVIDER", "duckduckgo-google")
        )
        google_flag = stored.get("google_live_enabled")
        app.state.google_live_enabled = (
            google_flag if google_flag is not None
            else app.state.retrieval_mode == "live" and google_search_enabled()
        )
        app.state.retrieval_api_token = stored.get(
            "retrieval_api_token", os.getenv("NEXUS_API_TOKEN", "")
        )
        service = create_service(
            browser, mode=app.state.retrieval_mode,
            google_enabled=app.state.google_live_enabled,
            provider=app.state.search_provider,
        )
        app.state.retrieval_registry = RetrievalToolRegistry(service)
        app.state.retrieval_tools = app.state.retrieval_registry.web
        # Syncs adapter_context.web to the service built above, then starts
        # the engine scheduler (#59): duties fire with or without a shell.
        await _runtime().start()
        try:
            yield
        finally:
            await shutdown_engine()


app = FastAPI(title="NEXUS OS Agent Brain", version="0.3.0", lifespan=lifespan,
              description="AI-Core runs and independent public web retrieval. "
                          "Retrieval endpoints require NEXUS_API_TOKEN; fixtures return synthetic data.")

runtime: ApiRuntime | None = None


def _runtime() -> ApiRuntime:
    global runtime
    if runtime is None:
        runtime = ApiRuntime.build()
    if hasattr(app.state, "retrieval_tools"):
        runtime.engine.adapter_context.web = app.state.retrieval_tools
    return runtime


def _core() -> CoreEngine:
    return _runtime().engine


app.include_router(create_v1_router(_runtime))
install_error_handlers(app)
core_validation_error = app.exception_handlers[RequestValidationError]


async def combined_validation_error(request, error):
    if request.url.path.startswith("/api/v1/web/"):
        return await validation_error(request, error)
    return await core_validation_error(request, error)


app.include_router(retrieval_router)
app.add_middleware(RetrievalRequestMiddleware)
app.add_exception_handler(RetrievalError, domain_error)
app.add_exception_handler(RequestValidationError, combined_validation_error)
# Added last so it is the outermost middleware and answers preflights first.
install_local_cors(app)


async def shutdown_engine() -> None:
    global runtime
    if runtime is not None:
        await runtime.aclose()
        runtime = None


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "service": "nexus-engine"}


# ---------------------------------------------------------------------------
# AI-Core surface (contracts C1 and C5 decisions)
# ---------------------------------------------------------------------------


@app.post("/agent/requests")
async def agent_requests(payload: Any) -> dict:
    """Validate C1 at the Python boundary, persist it, run the main graph."""
    try:
        envelope = RequestEnvelope.from_raw(payload)
    except (ValidationError, ValueError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    result = await _core().handle_request(envelope)
    return result.as_dict()


@app.post("/agent/approvals/{approval_id}/decision")
async def approval_decision(approval_id: str, payload: Any) -> dict:
    """Apply a session-verified decision to a pending C5 and resume work."""
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="payload must be a JSON object")
    decision = payload.get("decision", "")
    session_id = payload.get("session_id", "")
    if decision not in ("approved", "rejected"):
        raise HTTPException(status_code=400, detail="decision must be approved or rejected")
    if not session_id:
        raise HTTPException(status_code=400, detail="session_id is required")
    try:
        result = await _core().resume_after_decision(approval_id, decision, session_id)
    except Exception as error:  # engine failure stays an operator-safe 500
        raise HTTPException(status_code=500, detail=f"engine failure: {error}") from error
    return result.as_dict()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
