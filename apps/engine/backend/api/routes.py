"""``/api/v1`` routes: agent runs (REST) and the session WebSocket.

    POST /api/v1/agent/runs                    start a run          -> 202
    GET  /api/v1/agent/runs/{run_id}           run snapshot
    POST /api/v1/agent/runs/{run_id}/resume    answer an interrupt  -> 202
    POST /api/v1/agent/runs/{run_id}/cancel    stop a run
    GET  /api/v1/agents[?session_id=]          agent roster (read-only)
    POST /api/v1/agents/{agent_id}/pause       roster verbs (#57)  -> 202; 409 when
    POST /api/v1/agents/{agent_id}/resume      the engine cannot honestly
    POST /api/v1/agents/{agent_id}/cancel      perform them (cancel completes the
    POST /api/v1/agents/{agent_id}/retry       in-flight call first, then stops;
    POST /api/v1/agents/{agent_id}/run_now    404 for unknown agents)
    GET  /api/v1/duties                        scheduled duties (#59)
    POST /api/v1/duties                        add a duty           -> 201
    PATCH /api/v1/duties/{duty_id}             change its schedule / missed-run policy
    DELETE /api/v1/duties/{duty_id}            remove a duty
    GET  /api/v1/tools                         registered tools + scope, policy, last use
    PATCH /api/v1/tools/{tool_id}              require approval for a tool (tighten-only)
    GET  /api/v1/settings                      effective engine settings (secrets as flags)
    PUT  /api/v1/settings                      apply + persist settings changes (live)
    PUT  /api/v1/workspaces/{workspace_id}     persist_workspace: save a shell layout
    GET  /api/v1/workspaces/{workspace_id}     load a saved shell layout (restore on launch)
    GET  /api/v1/health
    WS   /api/v1/ws?session_id={uuid}          events, agent.updated, ui.command(.ack), wm.state
    POST /api/v1/voice/tts                     synthesize speech (Piper / edge-tts)

Errors always use ``{"error": {"code", "message", "details"}}``.
"""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from typing import Any, Callable, Optional, Union
from uuid import UUID

from fastapi import APIRouter, FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.encoders import jsonable_encoder
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from agent.core import CoreEngine
from api.agents import AgentRoster
from api.commands import AgentCommands, AgentNotFound
from api.duties import CreateDutyBody, DutyNotFound, DutyService, UpdateDutyBody
from api.settings import SettingsError, UpdateSettingsBody, apply_persisted_engine_settings, get_settings, provider_catalog, provider_models, update_settings
from api.tools import PatchToolBody, list_tool_views, set_require_approval
from api.events import CLIENT_EVENTS, EventType, Source, WsEnvelope, api_error
from api.hub import SessionHub
from api.runs import RunConflict, RunManager, RunNotFound
from api.ui_bridge import UiCommandBridge
from api.voice import create_tts_routes
from config.engine_settings import EngineSettings, load_settings
from scheduler import Scheduler
from voice.tts import TtsProvider, build_tts

PREFIX = "/api/v1"


@dataclass
class ApiRuntime:
    """Everything the v1 surface needs, built once per process."""

    engine: CoreEngine
    hub: SessionHub
    runs: RunManager
    roster: AgentRoster
    commands: AgentCommands
    tts: TtsProvider
    scheduler: Scheduler
    duties: DutyService

    @classmethod
    def build(cls, settings: Optional[EngineSettings] = None) -> "ApiRuntime":
        settings = settings or load_settings()
        hub = SessionHub()
        bridge = UiCommandBridge(hub, ack_timeout_seconds=settings.ui_ack_timeout_seconds)
        engine = CoreEngine(settings, desktop_bridge=bridge)
        # The user's stored settings choices outrank env defaults on every boot.
        apply_persisted_engine_settings(engine)
        roster = AgentRoster(hub, engine.repos)
        engine.gateway.set_artifact_observer(roster.artifacts_changed)
        engine.worker.add_listener(roster.on_worker)
        runs = RunManager(engine, hub, roster)
        # One engine-side scheduler (#59); duties are its first consumer.
        scheduler = Scheduler(engine.repos)
        duties = DutyService(scheduler, roster, runs)
        return cls(
            engine=engine,
            hub=hub,
            runs=runs,
            roster=roster,
            commands=AgentCommands(engine, hub, roster, runs, duties),
            tts=build_tts(settings),
            scheduler=scheduler,
            duties=duties,
        )

    async def start(self) -> None:
        """Background work that needs the event loop: the scheduler catches
        up on missed slots, then keeps time."""
        await self.scheduler.start()

    async def aclose(self) -> None:
        await self.scheduler.stop()
        await self.engine.aclose()


# ---------------------------------------------------------------------------
# Request bodies
# ---------------------------------------------------------------------------


class CreateRunBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    session_id: str
    text: str = Field(min_length=1, max_length=4000)
    source: Source = Source.text
    ui_context: Optional[dict[str, Any]] = None


class ResumeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    resume: Union[bool, str]


class PersistWorkspaceBody(BaseModel):
    """``persist_workspace`` over REST. ``layout`` is the shell's versioned
    envelope; only its outer shape is checked here."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(default="Default", min_length=1, max_length=120)
    layout: dict[str, Any]


WORKSPACE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$")
MAX_LAYOUT_BYTES = 256 * 1024


def _layout_problem(layout: dict[str, Any]) -> Optional[str]:
    version = layout.get("version")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        return "layout.version must be a positive integer"
    if not isinstance(layout.get("savedAt"), str):
        return "layout.savedAt must be a string"
    if not isinstance(layout.get("session"), dict):
        return "layout.session must be an object"
    return None


def _error(status: int, code: str, message: str,
           details: Optional[dict[str, Any]] = None) -> JSONResponse:
    return JSONResponse(status_code=status, content=api_error(code, message, details))


def _is_uuid(value: str) -> bool:
    try:
        UUID(str(value))
    except (ValueError, TypeError):
        return False
    return True


# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------


def create_v1_router(get_runtime: Callable[[], ApiRuntime]) -> APIRouter:
    router = APIRouter(prefix=PREFIX)

    @router.get("/health")
    async def health() -> dict[str, Any]:
        runtime = get_runtime()
        return {"status": "ok", "service": "nexus-engine", "api_version": "v1",
                "model_provider": runtime.engine.settings.model_provider}

    @router.post("/agent/runs", status_code=202)
    async def create_run(body: CreateRunBody):
        if not _is_uuid(body.session_id):
            return _error(400, "INVALID_INPUT", "session_id must be a UUID")
        try:
            record = get_runtime().runs.start(
                body.text, body.session_id, body.source, body.ui_context
            )
        except (ValidationError, ValueError) as error:
            return _error(400, "INVALID_INPUT", str(error))
        return {"run_id": record.run_id, "session_id": record.session_id,
                "status": record.status}

    @router.get("/agent/runs/{run_id}")
    async def get_run(run_id: str):
        try:
            return get_runtime().runs.get(run_id).view()
        except RunNotFound:
            return _error(404, "NOT_FOUND", f"run {run_id} does not exist")

    @router.post("/agent/runs/{run_id}/resume", status_code=202)
    async def resume_run(run_id: str, body: ResumeBody):
        try:
            return (await get_runtime().runs.resume(run_id, body.resume)).view()
        except RunNotFound:
            return _error(404, "NOT_FOUND", f"run {run_id} does not exist")
        except RunConflict as error:
            return _error(409, "CONFLICT", str(error))
        except (ValidationError, ValueError) as error:
            return _error(400, "INVALID_INPUT", str(error))

    @router.post("/agent/runs/{run_id}/cancel")
    async def cancel_run(run_id: str):
        try:
            return (await get_runtime().runs.cancel(run_id)).view()
        except RunNotFound:
            return _error(404, "NOT_FOUND", f"run {run_id} does not exist")
        except RunConflict as error:
            return _error(409, "CONFLICT", str(error))

    @router.get("/agents")
    async def list_agents(session_id: Optional[str] = None):
        if session_id is not None and not _is_uuid(session_id):
            return _error(400, "INVALID_INPUT", "session_id must be a UUID")
        return {"agents": get_runtime().roster.list(session_id)}

    @router.get("/agent-policies")
    async def list_agent_policies() -> dict[str, Any]:
        return {"policies": get_runtime().engine.repos.agent_tool_policies.get_all()}

    @router.put("/agent-policies/{agent_role}")
    async def put_agent_policy(agent_role: str, body: dict[str, Any]):
        if not agent_role or len(agent_role) > 64:
            return _error(400, "INVALID_INPUT", "agent_role must be 1-64 chars")
        denied_tools = body.get("denied_tools")
        denied_groups = body.get("denied_capability_groups")
        if denied_tools is not None and not (isinstance(denied_tools, list) and all(isinstance(x, str) for x in denied_tools)):
            return _error(400, "INVALID_INPUT", "denied_tools must be a list of strings")
        if denied_groups is not None and not (isinstance(denied_groups, list) and all(isinstance(x, str) for x in denied_groups)):
            return _error(400, "INVALID_INPUT", "denied_capability_groups must be a list of strings")
        denied_arguments = body.get("denied_arguments")
        if denied_arguments is not None:
            if not isinstance(denied_arguments, list):
                return _error(400, "INVALID_INPUT", "denied_arguments must be a list of rules")
            for rule in denied_arguments:
                if not isinstance(rule, dict) or not isinstance(rule.get("field"), str) or not rule["field"]:
                    return _error(400, "INVALID_INPUT", "each denied_arguments rule needs a field")
                if not any(key in rule for key in ("equals", "prefix", "contains")):
                    return _error(400, "INVALID_INPUT", "each denied_arguments rule needs equals, prefix, or contains")
        runtime = get_runtime()
        saved = runtime.engine.repos.agent_tool_policies.set(
            agent_role,
            denied_tools=denied_tools,
            denied_capability_groups=denied_groups,
            denied_arguments=denied_arguments,
        )
        runtime.engine.repos.audit.append(
            "agent_policy_changed", None, None,
            {"agent_role": agent_role, "policy": saved},
        )
        runtime.roster.publish_policies()
        return {"role": agent_role, "policy": saved}

    # -- Roster verbs (#57): the per-agent command surface. ----------------

    async def _agent_verb(verb: str, agent_id: str, perform):
        try:
            result = perform(agent_id)
            if asyncio.iscoroutine(result):
                result = await result
            return result
        except AgentNotFound:
            return _error(404, "NOT_FOUND", f"agent {agent_id} is not on the roster")
        except RunNotFound as error:
            return _error(404, "NOT_FOUND", str(error.args[0]))
        except RunConflict as error:
            return _error(409, "CONFLICT", str(error))
        except (ValidationError, ValueError) as error:
            return _error(400, "INVALID_INPUT", str(error))

    @router.post("/agents/{agent_id}/pause", status_code=202)
    async def pause_agent(agent_id: str):
        return await _agent_verb("pause", agent_id, get_runtime().commands.pause)

    @router.post("/agents/{agent_id}/resume", status_code=202)
    async def resume_agent(agent_id: str):
        return await _agent_verb("resume", agent_id, get_runtime().commands.resume)

    @router.post("/agents/{agent_id}/cancel", status_code=202)
    async def cancel_agent(agent_id: str):
        return await _agent_verb("cancel", agent_id, get_runtime().commands.cancel)

    @router.post("/agents/{agent_id}/retry", status_code=202)
    async def retry_agent(agent_id: str):
        return await _agent_verb("retry", agent_id, get_runtime().commands.retry)

    @router.post("/agents/{agent_id}/run_now", status_code=202)
    async def run_now_agent(agent_id: str):
        return await _agent_verb("run_now", agent_id, get_runtime().commands.run_now)

    # -- Scheduled duties (#59): standing roster rows on the engine scheduler.

    @router.get("/duties")
    async def list_duties() -> dict[str, Any]:
        return {"duties": get_runtime().duties.list()}

    @router.post("/duties", status_code=201)
    async def create_duty(body: CreateDutyBody):
        try:
            return {"duty": get_runtime().duties.create(body)}
        except ValueError as error:
            return _error(400, "INVALID_INPUT", str(error))

    @router.patch("/duties/{duty_id}")
    async def update_duty(duty_id: str, body: UpdateDutyBody):
        try:
            return {"duty": get_runtime().duties.update(duty_id, body)}
        except DutyNotFound:
            return _error(404, "NOT_FOUND", f"duty {duty_id} does not exist")
        except ValueError as error:
            return _error(400, "INVALID_INPUT", str(error))

    @router.delete("/duties/{duty_id}")
    async def delete_duty(duty_id: str):
        try:
            return {"duty": get_runtime().duties.remove(duty_id)}
        except DutyNotFound:
            return _error(404, "NOT_FOUND", f"duty {duty_id} does not exist")

    @router.get("/tools")
    async def list_tools() -> dict[str, Any]:
        return {"tools": list_tool_views(get_runtime().engine)}

    @router.patch("/tools/{tool_id}")
    async def patch_tool(tool_id: str, body: PatchToolBody):
        view = set_require_approval(get_runtime().engine, tool_id, body.require_approval)
        if view is None:
            return _error(404, "TOOL_UNAVAILABLE", f"tool {tool_id} is not registered")
        return {"tool": view}

    # -- Settings (the shell's Settings app; real values, live swaps). ------

    @router.get("/settings")
    async def read_settings(request: Request) -> dict[str, Any]:
        return {"settings": get_settings(get_runtime().engine, request.app.state)}

    @router.put("/settings")
    async def put_settings(request: Request, body: UpdateSettingsBody):
        try:
            view = update_settings(get_runtime().engine, request.app.state, body)
        except SettingsError as error:
            return _error(error.status, error.code, error.message)
        return {"settings": view}

    @router.get("/providers")
    async def list_providers() -> dict[str, Any]:
        return {"providers": provider_catalog()}

    @router.get("/providers/models")
    async def list_provider_models(provider: Optional[str] = None, base_url: Optional[str] = None) -> dict[str, Any]:
        engine = get_runtime().engine
        models = await asyncio.to_thread(provider_models, engine, provider, base_url)
        return {"provider": provider or engine.settings.model_provider, "models": models}

    @router.put("/workspaces/{workspace_id}")
    async def persist_workspace(workspace_id: str, body: PersistWorkspaceBody):
        if not WORKSPACE_ID_RE.match(workspace_id):
            return _error(400, "INVALID_INPUT", "workspace_id must be 1-64 chars of [A-Za-z0-9_.:-]")
        problem = _layout_problem(body.layout)
        if problem:
            return _error(400, "INVALID_INPUT", problem)
        text = json.dumps(body.layout, separators=(",", ":"))
        if len(text.encode("utf-8")) > MAX_LAYOUT_BYTES:
            return _error(413, "PAYLOAD_TOO_LARGE", f"layout exceeds {MAX_LAYOUT_BYTES} bytes")
        get_runtime().engine.repos.workspaces.save(workspace_id, body.name, text)
        return {"saved": True, "workspace_id": workspace_id, "saved_at": body.layout["savedAt"]}

    @router.get("/workspaces/{workspace_id}")
    async def load_workspace(workspace_id: str):
        if not WORKSPACE_ID_RE.match(workspace_id):
            return _error(400, "INVALID_INPUT", "workspace_id must be 1-64 chars of [A-Za-z0-9_.:-]")
        row = get_runtime().engine.repos.workspaces.get(workspace_id)
        if row is None:
            return _error(404, "NOT_FOUND", f"workspace {workspace_id} does not exist")
        try:
            layout = json.loads(row["layout"])
        except (TypeError, ValueError):
            return _error(500, "STORAGE_CORRUPT", f"workspace {workspace_id} layout is not valid JSON")
        return {"workspace_id": row["id"], "name": row["name"], "layout": layout,
                "created_at": row["created_at"]}

    router.include_router(create_tts_routes(lambda: get_runtime().tts))

    @router.websocket("/ws")
    async def session_socket(websocket: WebSocket, session_id: str = "") -> None:
        if not _is_uuid(session_id):
            await websocket.close(code=1008, reason="session_id must be a UUID")
            return
        runtime = get_runtime()
        await websocket.accept()
        queue = runtime.hub.subscribe(session_id)
        pump = asyncio.create_task(_pump(websocket, queue))
        try:
            while True:
                raw = await websocket.receive_text()
                reply = _handle_client_message(runtime.hub, session_id, raw)
                if reply is not None:
                    queue.put_nowait(reply)  # only this socket sees its own errors
        except WebSocketDisconnect:
            pass
        finally:
            runtime.hub.unsubscribe(session_id, queue)
            pump.cancel()

    return router


async def _pump(websocket: WebSocket, queue: "asyncio.Queue[dict[str, Any]]") -> None:
    while True:
        message = await queue.get()
        await websocket.send_json(message)


def _handle_client_message(hub: SessionHub, session_id: str, raw: str) -> Optional[dict[str, Any]]:
    """Apply one client -> server message. Returns an error envelope for
    this socket when the message is rejected, else None."""
    run_id = None
    try:
        message = WsEnvelope.model_validate(json.loads(raw))
        run_id = message.run_id
        if message.type not in CLIENT_EVENTS:
            raise ValueError(f"clients may only send {sorted(e.value for e in CLIENT_EVENTS)}")
        if message.session_id != session_id:
            raise ValueError("session_id does not match this socket")
        if message.type == EventType.wm_state:
            hub.set_wm_state(session_id, message.data)
        elif message.type == EventType.ui_command_ack:
            command_id = message.data.get("command_id")
            if not command_id or not hub.resolve_ack(str(command_id), message.data):
                raise ValueError(f"no pending ui.command with command_id {command_id!r}")
    except (ValueError, ValidationError) as error:  # JSONDecodeError is a ValueError
        return WsEnvelope(type=EventType.run_error, session_id=session_id, run_id=run_id,
                          data=api_error("INVALID_INPUT", str(error))).wire()
    return None


# The shell runs on a different origin from the engine: the Vite dev server
# (http://localhost:5173) or the Tauri webview (tauri://localhost on macOS/Linux,
# http://tauri.localhost on Windows). Only local origins are allowed.
LOCAL_ORIGIN_REGEX = r"^(tauri://localhost|https?://(localhost|127\.0\.0\.1|tauri\.localhost)(:\d+)?)$"


def install_local_cors(app: FastAPI) -> None:
    """Let the local shell call the REST surface from its own origin."""
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=LOCAL_ORIGIN_REGEX,
        allow_methods=["GET", "POST", "PUT", "PATCH"],
        allow_headers=["content-type"],
    )


def install_error_handlers(app: FastAPI) -> None:
    """Give ``/api/v1`` body-validation failures the shared error shape;
    legacy routes keep FastAPI's default 422."""

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        if request.url.path.startswith(PREFIX):
            return _error(400, "INVALID_INPUT", "request body failed validation",
                          {"errors": jsonable_encoder(exc.errors())})
        return await request_validation_exception_handler(request, exc)
