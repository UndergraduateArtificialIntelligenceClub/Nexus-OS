"""AgentRoster: a stable identity and an honest status for every engine agent.

Answers "what is this agent doing, for whom, since when?" for the agents
manager (docs/agents-manager/agent-identity.md).

Two kinds of agents exist per run:

- one ``supervisor`` agent (``supervisor:<run_id>``): the main graph working
  on the run, on every route
- one worker agent per task packet (``agent_id`` = the task id): the bounded
  worker pass for a discovery / knowledge / desktop / recipe task

Scheduled duties (#59) add one engine-wide row per duty (``duty:<duty_id>``,
role ``duty``): it belongs to no session, so every session's roster lists it
and every open socket hears its ``agent.updated``. ``api/duties.py`` owns it.

The roster only observes. Status comes from facts the engine already
records: run transitions (RunManager), task packets created by the plan,
and worker passes (``TaskWorker.add_listener``). Every change is published
as ``agent.updated`` with the full identity; ``GET /api/v1/agents`` is the
catch-up path.
"""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

from api.events import AgentStatus, EventType
from api.hub import SessionHub
from api.ui_bridge import current_run_id, current_session_id
from schemas.contracts import AgentResult, AgentResultStatus, TaskPacket, utc_now_iso

# Artifacts exposed per roster row (#60); bounded by the repository too.
MAX_ROW_ARTIFACTS = 10

SUPERVISOR_ROLE = "supervisor"
DUTY_ROLE = "duty"
_LABEL_CHARS = 60
_ACTIVITY_CHARS = 200

# C9 AgentResult.status -> roster status. ``needs_input`` is only returned
# when policy created an approval, so ``waiting`` means a real decision is
# pending. ``blocked`` is an unknown_outcome receipt: the work cannot be
# verified and is never retried blindly, so it is surfaced as ``error``.
RESULT_STATUS: dict[AgentResultStatus, AgentStatus] = {
    AgentResultStatus.completed: AgentStatus.done,
    AgentResultStatus.needs_input: AgentStatus.waiting,
    AgentResultStatus.failed: AgentStatus.error,
    AgentResultStatus.blocked: AgentStatus.error,
}

_OPEN = (AgentStatus.idle.value, AgentStatus.running.value, AgentStatus.waiting.value)


def supervisor_id(run_id: str) -> str:
    return f"{SUPERVISOR_ROLE}:{run_id}"


def _clip(text: str, limit: int) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


@dataclass
class AgentRecord:
    agent_id: str
    role: str
    label: str
    status: str
    #: A duty row's latest run; None before its first run (#59).
    owner_run_id: Optional[str]
    #: None for an engine-wide row (a duty): every session sees it.
    session_id: Optional[str]
    last_activity: str = ""
    since: str = field(default_factory=utc_now_iso)
    updated_at: str = field(default_factory=utc_now_iso)
    #: Duty rows only: schedule, next run, missed-run policy (#59).
    duty: Optional[dict[str, Any]] = None
    #: Repositories for reading confirmed artifacts + per-agent permissions.
    repos: Any = None

    def view(self) -> dict[str, Any]:
        """Wire shape for ``agent.updated`` and ``GET /api/v1/agents``."""
        view = {
            "agent_id": self.agent_id,
            "role": self.role,
            "label": self.label,
            "status": self.status,
            "since": self.since,
            "owner_run_id": self.owner_run_id,
            "last_activity": self.last_activity,
            "updated_at": self.updated_at,
        }
        if self.duty is not None:
            view["duty"] = dict(self.duty)
        if self.repos is not None:
            policy = self.repos.agent_tool_policies.get(self.role)
            view["permissions"] = {
                "denied_tools": policy.get("denied_tools", []),
                "denied_capability_groups": policy.get("denied_capability_groups", []),
                "denied_arguments": policy.get("denied_arguments", []),
            }
            artifacts = self._artifacts()
            view["artifacts"] = [
                {
                    "artifact_id": row["artifact_id"],
                    "path": row["path"],
                    "title": row.get("title") or Path(row["path"]).name,
                    "media_type": row.get("media_type"),
                }
                for row in artifacts
            ]
        return view

    def _artifacts(self) -> list[dict[str, Any]]:
        """Confirmed files this agent produced (#60), bounded and never pending."""
        if self.repos is None or self.role == DUTY_ROLE:
            return []
        if self.role == SUPERVISOR_ROLE:
            if not self.owner_run_id:
                return []
            return self.repos.artifacts.list_for_run(self.owner_run_id, MAX_ROW_ARTIFACTS)
        return self.repos.artifacts.list_for_task(self.agent_id, MAX_ROW_ARTIFACTS)


class AgentRoster:
    def __init__(self, hub: SessionHub, repos: Any = None) -> None:
        self._hub = hub
        self._repos = repos
        self._agents: OrderedDict[str, AgentRecord] = OrderedDict()
        self._listeners: list[Callable[[dict[str, Any]], None]] = []

    def add_listener(self, listener: Callable[[dict[str, Any]], None]) -> None:
        """Hear every published row (the duty service mirrors its runs)."""
        self._listeners.append(listener)

    def artifacts_changed(self, agent_id: str) -> None:
        """Publish the row's new confirmed artifact list (#60)."""
        record = self._agents.get(agent_id)
        if record is not None:
            self._publish(record)

    def publish_policies(self) -> None:
        """Re-publish rows after a Tools manager policy edit (#61)."""
        for record in list(self._agents.values()):
            self._publish(record)

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------

    def list(self, session_id: Optional[str] = None) -> list[dict[str, Any]]:
        return [record.view() for record in self._agents.values()
                if session_id is None or record.session_id in (session_id, None)]

    def get(self, agent_id: str) -> Optional[dict[str, Any]]:
        """One roster row, or None when the engine does not know the agent."""
        record = self._agents.get(agent_id)
        return record.view() if record is not None else None

    # ------------------------------------------------------------------
    # Run transitions (called by RunManager)
    # ------------------------------------------------------------------

    def run_running(self, run_id: str, session_id: str, activity: str) -> None:
        self._upsert(supervisor_id(run_id), SUPERVISOR_ROLE, SUPERVISOR_ROLE,
                     run_id, session_id, AgentStatus.running, activity)

    def run_paused(self, run_id: str, activity: str) -> None:
        """#57: a cooperative pause halts the supervisor; its task rows keep
        the statuses their completed passes left them with."""
        self._update(supervisor_id(run_id), AgentStatus.paused, activity)

    def run_waiting(self, run_id: str, activity: str) -> None:
        self._update(supervisor_id(run_id), AgentStatus.waiting, activity)

    def task_cancelled(self, agent_id: str) -> None:
        """#57: a cancelled task is `done` with that word in its activity; the
        status set has no `cancelled` (agent identity contract)."""
        self._update(agent_id, AgentStatus.done, "cancelled")

    def run_finished(self, run_id: str, status: AgentStatus, activity: str) -> None:
        """Close the run: the supervisor takes ``status``; worker agents
        that are still open can no longer progress, so they are closed with
        a reason instead of being left looking alive."""
        for record in list(self._agents.values()):
            if record.owner_run_id != run_id or record.role in (SUPERVISOR_ROLE, DUTY_ROLE):
                continue
            if record.status == AgentStatus.idle.value:
                self._update(record.agent_id, AgentStatus.done,
                             "not started: the run ended first")
            elif record.status in _OPEN:
                closing = AgentStatus.done if status == AgentStatus.done else AgentStatus.error
                self._update(record.agent_id, closing, activity)
        self._update(supervisor_id(run_id), status, activity)

    def tasks_planned(self, run_id: str, session_id: str, packets: Iterable[TaskPacket]) -> None:
        """Planned packets are known but not started yet (``idle``)."""
        for packet in packets:
            if packet.task_id not in self._agents:
                self._upsert(packet.task_id, packet.assigned_to.value,
                             _clip(packet.objective, _LABEL_CHARS), run_id, session_id,
                             AgentStatus.idle, "planned")

    def forget_run(self, run_id: str) -> None:
        """A duty row outlives its runs; only the run's own agents go."""
        for agent_id in [a for a, r in self._agents.items()
                         if r.owner_run_id == run_id and r.role != DUTY_ROLE]:
            del self._agents[agent_id]

    # ------------------------------------------------------------------
    # Duty rows (#59, called by api/duties.py)
    # ------------------------------------------------------------------

    def put_duty(self, agent_id: str, label: str, status: AgentStatus, activity: str,
                 run_id: Optional[str], duty: dict[str, Any]) -> None:
        """Upsert one engine-wide duty row and publish it to every session."""
        activity = _clip(activity, _ACTIVITY_CHARS)
        label = _clip(label, _LABEL_CHARS)
        record = self._agents.get(agent_id)
        if record is None:
            record = AgentRecord(agent_id=agent_id, role=DUTY_ROLE, label=label,
                                 status=status.value, owner_run_id=run_id, session_id=None,
                                 last_activity=activity, duty=dict(duty), repos=self._repos)
            self._agents[agent_id] = record
        else:
            if (record.status, record.label, record.last_activity, record.owner_run_id,
                    record.duty) == (status.value, label, activity, run_id, duty):
                return
            now = utc_now_iso()
            if record.status != status.value:
                record.status = status.value
                record.since = now
            record.label = label
            record.last_activity = activity
            record.owner_run_id = run_id
            record.duty = dict(duty)
            record.updated_at = now
        self._publish(record)

    def remove_duty(self, agent_id: str) -> None:
        """A removed duty's row closes as ``done`` (open rosters cannot drop a
        row from an event), then leaves the roster: the next catch-up list
        no longer has it."""
        self._update(agent_id, AgentStatus.done, "duty removed")
        self._agents.pop(agent_id, None)

    # ------------------------------------------------------------------
    # Worker passes (TaskWorker listener)
    # ------------------------------------------------------------------

    def on_worker(self, kind: str, packet: TaskPacket, result: Optional[AgentResult]) -> None:
        run_id, session_id = current_run_id.get(), current_session_id.get()
        if run_id is None or session_id is None:
            return  # not part of an /api/v1 run (e.g. the legacy C1 route)
        if kind == "started":
            self._upsert(packet.task_id, packet.assigned_to.value,
                         _clip(packet.objective, _LABEL_CHARS), run_id, session_id,
                         AgentStatus.running, packet.objective)
        elif kind == "finished":
            if result is None:
                self._update(packet.task_id, AgentStatus.error, "worker produced no result")
            else:
                self._update(packet.task_id, RESULT_STATUS[result.status], result.summary)

    # ------------------------------------------------------------------
    # Internals
    # ------------------------------------------------------------------

    def _upsert(self, agent_id: str, role: str, label: str, run_id: str, session_id: str,
                status: AgentStatus, activity: str) -> None:
        if agent_id not in self._agents:
            self._agents[agent_id] = AgentRecord(
                agent_id=agent_id, role=role, label=label, status=status.value,
                owner_run_id=run_id, session_id=session_id,
                last_activity=_clip(activity, _ACTIVITY_CHARS),
                repos=self._repos,
            )
            self._publish(self._agents[agent_id])
            return
        self._update(agent_id, status, activity)

    def _update(self, agent_id: str, status: AgentStatus, activity: str) -> None:
        record = self._agents.get(agent_id)
        if record is None:
            return
        activity = _clip(activity, _ACTIVITY_CHARS)
        if record.status == status.value and record.last_activity == activity:
            return
        now = utc_now_iso()
        if record.status != status.value:
            record.status = status.value
            record.since = now
        record.last_activity = activity
        record.updated_at = now
        self._publish(record)

    def _publish(self, record: AgentRecord) -> None:
        view = record.view()
        if record.session_id is None:
            self._hub.broadcast(EventType.agent_updated, view, run_id=record.owner_run_id)
        else:
            self._hub.publish(record.session_id, EventType.agent_updated, view,
                              run_id=record.owner_run_id)
        for listener in self._listeners:
            listener(view)
