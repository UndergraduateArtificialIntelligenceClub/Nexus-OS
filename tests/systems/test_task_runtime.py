"""Multi-step task runtime tests (issue #39).

Covers the acceptance criteria that live in the task queue layer:

- the ready set drains in task-queue priority order (highest first),
  integrated with the main LangGraph (no competing orchestrator)
- packet priority persists in the canonical task record
- system test: a 3-step plan whose middle step fails triages to exactly one
  bounded replan (r0 failed -> r1 completed), then finishes with a summary

Gateway/policy-per-step and replan bounds are covered by test_supervision.py
and test_gateway.py; run-level cancel by the API flow tests.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from uuid import uuid4

import pytest

from config.engine_settings import EngineSettings
from schemas.contracts import (
    AgentRole,
    RequestEnvelope,
    TaskPacket,
    TaskScope,
    utc_now_iso,
)

SESSION = "11111111-1111-1111-1111-111111111111"


@pytest.fixture()
def single_slot_engine(tmp_path: Path):
    """Engine with one parallel dispatch slot (frozen settings, so the
    override happens at construction)."""
    from agent.core import CoreEngine

    core = CoreEngine(EngineSettings.for_test(tmp_path, max_parallel_tasks=1))
    try:
        yield core
    finally:
        core.close()


def run(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


def envelope(user_input: str) -> RequestEnvelope:
    return RequestEnvelope(
        request_id=str(uuid4()), session_id=SESSION, user_input=user_input,
        submitted_at=utc_now_iso(),
    )


def knowledge_packet(request: RequestEnvelope, step: str, priority: int,
                     revision: int = 0) -> TaskPacket:
    return TaskPacket(
        task_id=f"task:{request.request_id}:{step}:r{revision}",
        request_id=request.request_id,
        assigned_to=AgentRole.knowledge,
        objective=f"Answer from durable knowledge: {step}",
        input_refs=[],
        allowed_capabilities=["memory_lookup"],
        scope=TaskScope(max_steps=2),
        idempotency_key=f"supervised:{request.request_id}:{step}:r{revision}",
        attempt=revision,
        priority=priority,
    )


def audit_rows(engine, request_id: str):
    return engine.repos.audit.list_for_request(request_id)


# ---------------------------------------------------------------------------
# Task queue: priority ordering of the ready set (issue #39 criterion 1)
# ---------------------------------------------------------------------------


def test_ready_set_drains_in_priority_order(single_slot_engine):
    """Three independent ready tasks with one parallel slot: the queue
    drains 9 -> 5 -> 1, not plan order (1, 5, 9 as submitted)."""
    engine = single_slot_engine
    request = envelope("Research the priority queue discipline today")

    async def fake(request_env, memory_context, revision=0, parent_task_ids=None):
        packets = [
            knowledge_packet(request_env, "low", priority=1, revision=revision),
            knowledge_packet(request_env, "high", priority=9, revision=revision),
            knowledge_packet(request_env, "mid", priority=5, revision=revision),
        ]
        return packets, []

    engine.supervisor.plan_with_queries = fake

    result = run(engine.handle_request(request))
    assert result.status == "completed"

    details = [json.loads(row["detail"])
               for row in audit_rows(engine, request.request_id)
               if row["event_type"] == "node_dispatch_ready_tasks"]
    # the dispatched batch is the priority-ordered head of the ready set
    dispatched = [task_id for detail in details
                  for task_id in detail["order"][:detail["parallel"]]]
    assert all(task_id.endswith(":r0") for task_id in dispatched)
    steps = [task_id.rsplit(":", 2)[-2] for task_id in dispatched]
    assert steps == ["high", "mid", "low"]
    # each pass defers the priority-sorted remainder
    assert details[0]["deferred"] == [task_id for task_id in details[0]["order"]
                                      if task_id not in details[0]["order"][:1]]
    # every step still went through the gateway (criterion 3, unchanged)
    receipts = [row for row in audit_rows(engine, request.request_id)
                if row["event_type"] == "receipt_recorded"]
    assert len(receipts) == 3


def test_packet_priority_persists(engine):
    request = envelope("Research the persistence discipline today")
    high = knowledge_packet(request, "high", priority=9)
    default = knowledge_packet(request, "mid", priority=5)
    engine.repos.tasks.create(high)
    engine.repos.tasks.create(default)
    assert engine.repos.tasks.get(high.task_id)["priority"] == 9
    assert engine.repos.tasks.get(default.task_id)["priority"] == 5
    # the payload round-trips the queue field too
    assert json.loads(engine.repos.tasks.get(high.task_id)["payload"])["priority"] == 9


def test_default_priority_is_queue_middle(engine):
    from schemas.contracts import TaskPacket as TP

    plain = TP(
        task_id="task:x:ground:r0", request_id="x", assigned_to=AgentRole.knowledge,
        objective="o", allowed_capabilities=["memory_lookup"], idempotency_key="k",
    )
    assert plain.priority == 5


# ---------------------------------------------------------------------------
# System test (#39 criterion 5): 3-step plan, failing middle step -> triage
# ---------------------------------------------------------------------------


def test_three_step_plan_middle_failure_triages_to_replan(engine):
    """ground -> discovery -> report; the middle step fails deterministically
    (empty capability allow-list, denied before the gateway). Correct triage:
    the failed step replans once (RETRY within budget), dependencies gate the
    report until the replanned discovery completes, and the bound stops a
    second revision."""
    seeded = ("NEXUS desktop architecture decision: Python owns backend "
              "authority while Rust stays a typed native window executor.")
    engine.repos.memories.create(
        memory_id="memory:seeded", tier="M3", kind="fact", content=seeded,
        title="architecture decision", provenance_refs=["seed:test"],
        confidence=0.95, sensitivity="normal",
    )
    original = engine.supervisor.plan_with_queries
    revisions: list[int] = []

    async def fake(request_env, memory_context, revision=0, parent_task_ids=None):
        revisions.append(revision)
        packets, queries = await original(
            request_env, memory_context, revision, parent_task_ids
        )
        if revision == 0:  # only the first plan fails: triage -> one replan
            packets = [
                packet.model_copy(update={"allowed_capabilities": []})
                if packet.assigned_to == AgentRole.discovery else packet
                for packet in packets
            ]
        return (packets, queries)

    engine.supervisor.plan_with_queries = fake
    result = run(engine.handle_request(
        envelope("Research the bounded memory topic today")))

    assert result.status == "completed"
    assert revisions == [0, 1]  # exactly one bounded replan, never r2
    tasks = engine.repos.tasks.list_for_request(result.request_id)
    failed = [row for row in tasks if row["task_id"].endswith(":r0")
              and row["assigned_to"] == "discovery"]
    recovered = [row for row in tasks if row["task_id"].endswith(":r1")
                 and row["assigned_to"] == "discovery"]
    assert failed and all(row["status"] == "failed" for row in failed)
    assert recovered and all(row["status"] == "completed" for row in recovered)
    assert not [row for row in tasks if row["task_id"].endswith(":r2")]
    replanned = {json.loads(row["detail"])["revision"]
                 for row in audit_rows(engine, result.request_id)
                 if row["event_type"] == "task_replanned"}
    assert replanned == {1}
    # the run still ends in a user-facing summary (criterion 2)
    assert result.response_text
