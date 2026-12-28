"""Agent artifacts linked into the Files viewer (#60) and per-agent tool
permissions enforced in the ExecutionGateway (#61).
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agent.execution.context import current_execution_id, current_run_id, current_task_id
from agent.tools.registry import ToolRegistry
from api import ApiRuntime, create_v1_router, install_error_handlers
from config.engine_settings import EngineSettings
from schemas.contracts import (
    AgentRole,
    ErrorCode,
    ExecutionRequest,
    RequestEnvelope,
    ReceiptStatus,
    utc_now_iso,
)

SESSION = "66666666-6666-6666-6666-666666666666"
REQUEST = "33333333-3333-3333-3333-333333333333"
TASK = "task:g:artifacts"
PROPOSAL = "proposal:g:artifacts"


@pytest.fixture()
def runtime(tmp_path):
    rt = ApiRuntime.build(EngineSettings.for_test(tmp_path, ui_ack_timeout_seconds=0.5))
    try:
        yield rt
    finally:
        rt.engine.close()


@pytest.fixture()
def client(runtime):
    app = FastAPI()
    app.include_router(create_v1_router(lambda: runtime))
    install_error_handlers(app)
    with TestClient(app) as test_client:
        yield test_client


def _start(client: TestClient, text: str) -> str:
    response = client.post("/api/v1/agent/runs", json={"session_id": SESSION, "text": text})
    assert response.status_code == 202, response.text
    return response.json()["run_id"]


def _until(ws, event_type: str, limit: int = 80) -> list[dict]:
    events = []
    for _ in range(limit):
        events.append(ws.receive_json())
        if events[-1]["type"] == event_type:
            return events
    raise AssertionError(f"no {event_type}; got {[e['type'] for e in events]}")


def _roster(client: TestClient) -> dict[str, dict]:
    return {a["agent_id"]: a for a in
            client.get("/api/v1/agents", params={"session_id": SESSION}).json()["agents"]}


def _poll(client: TestClient, agent_id: str, status: str, seconds: float = 10) -> dict:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        row = _roster(client).get(agent_id)
        if row is not None and row["status"] == status:
            return row
        time.sleep(0.02)
    raise AssertionError(f"{agent_id} never reached {status}: {_roster(client).get(agent_id)}")


def run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


# --- #60: roster artifacts ---------------------------------------------------


def test_report_artifact_is_linked_from_roster_and_bounded(client, runtime):
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        run_id = _start(client, "research langgraph checkpointers and write a report")
        _until(ws, "run.interrupt")
        client.post(f"/api/v1/agent/runs/{run_id}/resume", json={"resume": "yes"})
        _until(ws, "run.completed")

    roster = _roster(client)
    producers = [row for row in roster.values() if row["role"] == "knowledge" and row["artifacts"]]
    assert len(producers) == 1
    artifacts = producers[0]["artifacts"]
    assert len(artifacts) == 1
    artifact = artifacts[0]
    assert artifact["artifact_id"].startswith("artifact:")
    assert Path(artifact["path"]).is_file()
    assert Path(artifact["path"]).name in artifact["path"]
    assert artifact["title"]

    # The supervisor row exposes the run's artifacts too, so deliverables are
    # one click away from either row.
    supervisor = roster[f"supervisor:{run_id}"]
    assert [a["artifact_id"] for a in supervisor["artifacts"]] == [artifact["artifact_id"]]


def test_artifact_list_is_bounded_by_retention_policy(client, runtime):
    repos = runtime.engine.repos
    task_id = "task:retention"
    run_id = "run:retention"
    root = runtime.engine.settings.artifact_root
    root.mkdir(parents=True, exist_ok=True)
    # Register 13 confirmed artifacts for one owner; only the newest 10 stay.
    for i in range(13):
        path = root / f"retention-{i}.md"
        path.write_text(f"report {i}", encoding="utf-8")
        repos.artifacts.register(
            artifact_id=f"artifact:retention:{i}", path=str(path),
            media_type="text/markdown", title=f"Report {i}", request_id=None,
            task_id=task_id, owner_run_id=run_id, status="confirmed",
        )
        repos.artifacts.prune()
    rows = repos.artifacts.list_for_task(task_id)
    assert len(rows) == 10
    assert "artifact:retention:12" in {r["artifact_id"] for r in rows}
    assert "artifact:retention:0" not in {r["artifact_id"] for r in rows}


def test_post_cancel_cleanup_removes_pending_artifacts_and_references(runtime):
    """A cancelled execution's pending artifact file and row disappear; no
    roster reference is left behind (#60)."""
    engine = runtime.engine
    root = engine.settings.artifact_root
    root.mkdir(parents=True, exist_ok=True)
    path = root / "cancelled-report.md"
    path.write_text("written before the cancel landed", encoding="utf-8")

    execution = ExecutionRequest(
        execution_id="exec:cancelled", proposal_id=PROPOSAL,
        proposal_fingerprint="fp", idempotency_key="key:cancelled",
        granted_capability_refs=["document_create"],
    )
    engine.repos.artifacts.register(
        artifact_id="artifact:cancelled", path=str(path),
        media_type="text/markdown", title="Cancelled report", request_id=None,
        task_id="task:cancelled", execution_id=execution.execution_id,
        owner_run_id="run:cancelled", status="pending",
    )
    # Simulate an execution interrupted before its receipt was recorded.
    engine.gateway._settle_artifacts(execution, succeeded=False)
    assert not path.exists()
    assert engine.repos.artifacts.get("artifact:cancelled") is None
    assert engine.repos.artifacts.list_for_task("task:cancelled") == []
    assert engine.repos.artifacts.list_for_run("run:cancelled") == []


def test_cancel_run_leaves_no_orphaned_artifact_references(client, runtime):
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        run_id = _start(client, "research langgraph checkpointers and write a report")
        _until(ws, "run.interrupt")
        client.post(f"/api/v1/agent/runs/{run_id}/cancel")
        _until(ws, "run.completed")

    roster = _roster(client)
    assert all(row["artifacts"] == [] for row in roster.values())
    pending = [row for row in runtime.engine.repos.artifacts._fetch_all(
        "SELECT * FROM knowledge_artifacts WHERE status = 'pending'"
    ) if row["owner_run_id"] == run_id]
    assert pending == []


def _create_report(engine, run_id: str, title: str, body: str) -> Path:
    from agent.execution.adapters import document_create

    async def create():
        current_run_id.set(run_id)
        current_task_id.set(f"task:{run_id}")
        current_execution_id.set(f"exec:{run_id}")
        return await document_create({"title": title, "content": body}, engine.adapter_context)

    output = run(create())
    engine.repos.artifacts.confirm(f"exec:{run_id}")
    return Path(output["path"])


def test_cancelling_a_run_keeps_another_runs_same_titled_report(runtime):
    """Cleanup deletes by path, so two runs must never share a file (#60)."""
    from api.artifact_cleanup import cleanup_run_artifacts

    engine = runtime.engine
    first = _create_report(engine, "run:first", "Weekly report", "first")
    second = _create_report(engine, "run:second", "Weekly report", "second")
    assert first != second
    cleanup_run_artifacts(engine, runtime.roster, "run:second")
    assert not second.exists()
    assert first.read_text(encoding="utf-8") == "first"
    assert [r["path"] for r in engine.repos.artifacts.list_for_run("run:first")] == [str(first)]


def test_retention_never_prunes_ownerless_reports(runtime):
    """Reports from before roster linkage have no owner and are kept (#60)."""
    engine = runtime.engine
    root = engine.settings.artifact_root
    root.mkdir(parents=True, exist_ok=True)
    legacy = [root / f"legacy-{i}.md" for i in range(13)]
    for i, path in enumerate(legacy):
        path.write_text("old", encoding="utf-8")
        engine.repos.artifacts.register(
            artifact_id=f"artifact:legacy:{i}", path=str(path),
            media_type="text/markdown", title=path.stem, request_id=None,
        )
    _create_report(engine, "run:new", "New report", "new")
    assert all(path.exists() for path in legacy)


# --- #61: gateway-enforced per-agent permissions ----------------------------


def test_roster_row_shows_agent_policy_denial_reason(client, runtime):
    """Deny-by-exception: a narrowed agent attempting a gated tool gets a
    policy denial event and its roster row shows the failure reason (#61)."""
    runtime.engine.repos.agent_tool_policies.set("recipe", denied_tools=["open_application"])
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        run_id = _start(client, "open browser")
        _until(ws, "run.interrupt")
        client.post(f"/api/v1/agent/runs/{run_id}/resume", json={"resume": "yes"})
        _until(ws, "run.completed")

    roster = _roster(client)
    task = next(row for row in roster.values() if row["role"] == "recipe")
    assert task["status"] == "error"
    assert "blocked by agent policy: open_application" in task["last_activity"]
    assert "agent_policy:tool:open_application" in task["last_activity"]
    assert task["permissions"]["denied_tools"] == ["open_application"]

    # The denial event records both the layer and the rule id.
    denied = runtime.engine.repos.audit._fetch_all(
        "SELECT * FROM audit_events WHERE event_type = 'policy_denied'"
    )
    assert denied
    detail = json.loads(denied[-1]["detail"])
    assert detail["denied_by"] == "agent_policy"
    assert detail["rule_id"] == "agent_policy:tool:open_application"
    assert detail["agent_role"] == "recipe"


def test_supervisor_policy_narrows_every_task_it_delegates(client, runtime):
    """The supervisor hands out every task, so its limits bind all of them (#61)."""
    runtime.engine.repos.agent_tool_policies.set("supervisor", denied_tools=["open_application"])
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        run_id = _start(client, "open browser")
        _until(ws, "run.interrupt")
        client.post(f"/api/v1/agent/runs/{run_id}/resume", json={"resume": "yes"})
        _until(ws, "run.completed")

    task = next(row for row in _roster(client).values() if row["role"] == "recipe")
    assert task["status"] == "error"
    assert "blocked by agent policy: open_application" in task["last_activity"]


def test_agent_policy_endpoint_is_the_tools_manager_seam(client):
    put = client.put("/api/v1/agent-policies/discovery",
                     json={
                         "denied_capability_groups": ["network.web"],
                         "denied_arguments": [{
                             "tool_id": "document_create", "field": "title", "prefix": "secret-",
                         }],
                     })
    assert put.status_code == 200
    assert put.json()["policy"]["denied_capability_groups"] == ["network.web"]
    policy = client.get("/api/v1/agent-policies").json()["policies"]["discovery"]
    assert policy["denied_tools"] == []
    assert policy["denied_capability_groups"] == ["network.web"]
    assert policy["denied_arguments"] == [{
        "tool_id": "document_create", "field": "title", "prefix": "secret-",
    }]
    bad = client.put("/api/v1/agent-policies/discovery", json={"denied_tools": "search_web"})
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "INVALID_INPUT"
    bad_rule = client.put("/api/v1/agent-policies/discovery",
                          json={"denied_arguments": [{"field": "title"}]})
    assert bad_rule.status_code == 400 and bad_rule.json()["error"]["code"] == "INVALID_INPUT"


def test_gateway_reads_policy_at_call_time_for_each_agent_role(runtime):
    """Agent X may call a tool while narrowed agent Y is denied the same tool,
    and tightening Y's policy mid-run affects Y's next call (#61 + comment)."""
    engine = runtime.engine
    envelope = RequestEnvelope.from_raw({
        "user_input": "diagnostics", "request_id": REQUEST,
        "session_id": SESSION, "submitted_at": utc_now_iso(),
    })
    engine.repos.requests.create(envelope)
    from agent.execution.policy import proposal_fingerprint as fp

    def proposal(task_id: str) -> dict:
        packet = dict(task_id=task_id, request_id=REQUEST, assigned_to="recipe",
                      objective="diagnostics", allowed_capabilities=["system_diagnostics"],
                      idempotency_key=f"key:{task_id}")
        return {
            "proposal_id": f"proposal:{task_id}", "task_id": task_id,
            "tool_id": "system_diagnostics", "tool_version": "1", "args": {},
            "target_refs": ["engine:local"], "reason": "diagnostics",
            "risk": "read_only", "side_effect": False,
            "proposal_fingerprint": fp(
                "system_diagnostics", "1", {}, ["engine:local"],
                __import__("schemas.contracts", fromlist=["TaskPacket"]).TaskPacket(**packet),
            ),
        }

    def seeded(task_id: str, role: str):
        engine.repos.tasks._exec(
            "INSERT INTO tasks (task_id, request_id, assigned_to, objective, status, payload, created_at) "
            "VALUES (:tid, :rid, :role, 'diagnostics', 'running', '{}', :ts)",
            {"tid": task_id, "rid": REQUEST, "role": role, "ts": utc_now_iso()},
        )
        p = proposal(task_id)
        engine.repos.proposals.create(
            __import__("schemas.contracts", fromlist=["ToolProposal"]).ToolProposal(**p), REQUEST
        )
        return p

    broad = seeded("task:broad", "knowledge")
    narrow = seeded("task:narrow", "discovery")
    engine.repos.agent_tool_policies.set("discovery", denied_tools=["system_diagnostics"])

    def receipt_for(p, key):
        execution = ExecutionRequest(
            execution_id=f"exec:{key}", proposal_id=p["proposal_id"],
            proposal_fingerprint=p["proposal_fingerprint"], idempotency_key=key,
            granted_capability_refs=["system_diagnostics"],
        )
        return run(engine.gateway.execute(
            execution, engine.adapter_context, approved_session_id=SESSION
        ))

    assert receipt_for(broad, "key:broad").status == ReceiptStatus.succeeded
    denied = receipt_for(narrow, "key:narrow")
    assert denied.status == ReceiptStatus.failed
    assert denied.error.code == ErrorCode.POLICY_DENIED
    assert "agent_policy" in denied.error.message

    # Tighten knowledge after its first call: the next one is denied.
    engine.repos.agent_tool_policies.set("knowledge", denied_tools=["system_diagnostics"])
    later = receipt_for(broad, "key:broad2")
    assert later.status == ReceiptStatus.failed
    assert later.error.code == ErrorCode.POLICY_DENIED
