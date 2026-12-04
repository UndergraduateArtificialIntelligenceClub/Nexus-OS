"""Scheduled duties (issue #59): standing roster rows that run on a schedule.

A duty is a request ("give me my morning brief") plus a schedule ("daily at
08:00"). It is a scheduler job of kind ``duty``. When it comes due the engine
starts an ordinary run with the duty's request, so the main graph, policy and
the execution gateway apply exactly as they do to a typed request. Shared
design doc: docs/automations/duties-and-actions.md.

On the roster a duty is one engine-wide row (``duty:<duty_id>``, role
``duty``) that every session sees:

- ``idle`` between runs, with its next run time in ``duty.next_run_at``
- while a run is going, the row mirrors that run's supervisor: ``running``,
  or ``waiting`` on a decision (the row's ``open`` answers it through the run)
- the run ends: back to ``idle`` (done or cancelled), or ``error`` if it failed

Duty runs belong to the engine, not to a shell page, so they use one
engine-owned session. Nobody can answer a clarify question there (the orb
speaks for a shell session, and the roster is not a chat surface), so a duty
run that asks one is stopped and the row says why.

Overlap is debounced: while a duty's run is still going, a due slot is
skipped (the row says so) and ``run_now`` is a typed 409.
"""

from __future__ import annotations

import asyncio
from typing import Any, Literal, Optional
from uuid import NAMESPACE_URL, uuid5

from pydantic import BaseModel, ConfigDict, Field

from api.agents import DUTY_ROLE, SUPERVISOR_ROLE, AgentRoster
from api.events import AgentStatus, InterruptKind, Source
from api.runs import TERMINAL, RunConflict, RunManager, RunNotFound, RunRecord
from scheduler import Fire, FireReason, Schedule, ScheduledJob, Scheduler
from scheduler.schedule import local_hhmm
from schemas.contracts import utc_now_iso

DUTY_KIND = "duty"
#: The engine-owned session every duty run uses.
DUTY_SESSION_ID = str(uuid5(NAMESPACE_URL, "nexus-os:duties"))

MissedRun = Literal["run_on_boot", "skip"]
_LIVE = (AgentStatus.running.value, AgentStatus.waiting.value, AgentStatus.paused.value)


class DutyNotFound(KeyError):
    pass


def duty_agent_id(duty_id: str) -> str:
    return f"{DUTY_ROLE}:{duty_id}"


class CreateDutyBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=60)
    request: str = Field(min_length=1, max_length=4000)
    schedule: Schedule
    missed_run: MissedRun = "skip"


class UpdateDutyBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schedule: Optional[Schedule] = None
    missed_run: Optional[MissedRun] = None


class DutyService:
    """The ``duty`` consumer of the engine scheduler."""

    def __init__(self, scheduler: Scheduler, roster: AgentRoster, runs: RunManager) -> None:
        self._scheduler = scheduler
        self._roster = roster
        self._runs = runs
        self._run_of: dict[str, str] = {}  # duty -> its latest run
        self._duty_of: dict[str, str] = {}  # run still going -> its duty
        self._unanswerable: dict[str, str] = {}  # run -> the question it asked
        self._stops: set[asyncio.Task[Any]] = set()
        scheduler.register(DUTY_KIND, self._on_fire)
        roster.add_listener(self._on_agent)
        # Duty rows persist across restarts: they come back from storage.
        for job in scheduler.list(DUTY_KIND):
            self._refresh(job)

    # ------------------------------------------------------------------
    # REST (/api/v1/duties) and the roster's run_now
    # ------------------------------------------------------------------

    def list(self) -> list[dict[str, Any]]:
        return [self.view(job) for job in self._scheduler.list(DUTY_KIND)]

    def create(self, body: CreateDutyBody) -> dict[str, Any]:
        job = self._scheduler.add(DUTY_KIND, body.label, body.schedule,
                                  missed_run=body.missed_run,
                                  payload={"request": body.request})
        self._refresh(job)
        return self.view(job)

    def update(self, duty_id: str, body: UpdateDutyBody) -> dict[str, Any]:
        self._job(duty_id)
        job = self._scheduler.update(duty_id, schedule=body.schedule,
                                     missed_run=body.missed_run)
        self._refresh(job)
        return self.view(job)

    def remove(self, duty_id: str) -> dict[str, Any]:
        """A run already going finishes as an ordinary run."""
        job = self._job(duty_id)
        self._scheduler.remove(duty_id)
        self._run_of.pop(duty_id, None)
        self._roster.remove_duty(duty_agent_id(duty_id))
        return self.view(job)

    def run_now(self, duty_id: str) -> RunRecord:
        job = self._job(duty_id)
        if self._busy(duty_id):
            raise RunConflict(
                f"{job.label} is already running (run {self._run_of[duty_id]}); "
                "a duty runs once at a time")
        return self._start(job, Source.ui, "started by run now")

    @staticmethod
    def view(job: ScheduledJob) -> dict[str, Any]:
        return {
            "duty_id": job.job_id,
            "agent_id": duty_agent_id(job.job_id),
            "label": job.label,
            "request": job.payload.get("request", ""),
            "schedule": job.schedule.model_dump(),
            "missed_run": job.missed_run,
            "next_run_at": job.next_run_at,
            "last_run_at": job.last_run_at,
            "last_status": job.last_status,
            "last_note": job.last_note,
            "created_at": job.created_at,
        }

    # ------------------------------------------------------------------
    # Scheduler consumer
    # ------------------------------------------------------------------

    def _on_fire(self, fire: Fire) -> None:
        job = fire.job
        if fire.reason == FireReason.skipped:
            self._scheduler.record(job.job_id, last_note=(
                f"missed {local_hhmm(fire.slot)} while the engine was off: skipped"))
            self._refresh(self._job(job.job_id))
            return
        if self._busy(job.job_id):
            # Debounce: one run per duty at a time; the slot is dropped, not queued.
            row = self._roster.get(duty_agent_id(job.job_id))
            status = AgentStatus(row["status"]) if row else AgentStatus.running
            self._show(job, status,
                       f"skipped {local_hhmm(fire.slot)}: the last run is still going")
            return
        trigger = ("missed while the engine was off, started on boot"
                   if fire.reason == FireReason.missed else "started on schedule")
        self._start(job, Source.schedule, trigger)

    def _start(self, job: ScheduledJob, source: Source, trigger: str) -> RunRecord:
        request = job.payload.get("request", "")
        record = self._runs.start(request, DUTY_SESSION_ID, source)
        self._run_of[job.job_id] = record.run_id
        self._duty_of[record.run_id] = job.job_id
        self._scheduler.record(job.job_id, last_run_at=utc_now_iso())
        self._show(self._job(job.job_id), AgentStatus.running, f"{trigger}: {request}")
        return record

    # ------------------------------------------------------------------
    # Mirror the duty's run (roster listener)
    # ------------------------------------------------------------------

    def _on_agent(self, view: dict[str, Any]) -> None:
        if view["role"] != SUPERVISOR_ROLE:
            return
        run_id = view["owner_run_id"]
        duty_id = self._duty_of.get(run_id)
        if duty_id is None:
            return
        job = self._scheduler.get(duty_id)
        if job is None:  # removed while its run was going
            self._duty_of.pop(run_id, None)
            return
        status, activity = view["status"], view["last_activity"]
        if status in (AgentStatus.done.value, AgentStatus.error.value):
            self._finish(job, run_id, status, activity)
            return
        if status == AgentStatus.waiting.value and self._asks_clarify(run_id):
            return
        self._show(job, AgentStatus(status), activity)

    def _finish(self, job: ScheduledJob, run_id: str, status: str, activity: str) -> None:
        del self._duty_of[run_id]
        question = self._unanswerable.pop(run_id, None)
        if question is not None:
            outcome, note = "error", f"last run stopped: it asked a question - {question}"
        elif status == AgentStatus.error.value:
            outcome, note = "error", f"last run failed: {activity}"
        elif activity == "cancelled":
            outcome, note = "cancelled", "last run cancelled"
        else:
            outcome, note = "done", f"last run done: {activity}"
        self._scheduler.record(job.job_id, last_status=outcome, last_note=note)
        self._refresh(self._job(job.job_id))

    def _asks_clarify(self, run_id: str) -> bool:
        """A clarify question in the duty session has nobody to answer it:
        stop the run (after the current task finishes settling it)."""
        interrupt = self._runs.get(run_id).interrupt or {}
        if interrupt.get("kind") != InterruptKind.clarify.value:
            return False
        self._unanswerable[run_id] = interrupt.get("message") or "clarify"
        stop = asyncio.get_running_loop().create_task(self._runs.cancel(run_id))
        self._stops.add(stop)
        stop.add_done_callback(self._stops.discard)
        return True

    # ------------------------------------------------------------------
    # Rows
    # ------------------------------------------------------------------

    def _refresh(self, job: ScheduledJob) -> None:
        """Re-show a duty's row after its job changed. A run still going
        keeps its word; otherwise the row tells the last outcome."""
        row = self._roster.get(duty_agent_id(job.job_id))
        if row is not None and row["status"] in _LIVE and self._busy(job.job_id):
            self._show(job, AgentStatus(row["status"]), row["last_activity"])
            return
        status = AgentStatus.error if job.last_status == "error" else AgentStatus.idle
        self._show(job, status, job.last_note or job.schedule.describe())

    def _show(self, job: ScheduledJob, status: AgentStatus, activity: str) -> None:
        self._roster.put_duty(
            duty_agent_id(job.job_id), job.label, status, activity,
            self._run_of.get(job.job_id),
            {
                "duty_id": job.job_id,
                "schedule": job.schedule.model_dump(),
                "missed_run": job.missed_run,
                "next_run_at": job.next_run_at,
                "last_run_at": job.last_run_at,
            },
        )

    def _busy(self, duty_id: str) -> bool:
        run_id = self._run_of.get(duty_id)
        if run_id is None:
            return False
        try:
            return self._runs.get(run_id).status not in TERMINAL
        except RunNotFound:
            return False

    def _job(self, duty_id: str) -> ScheduledJob:
        job = self._scheduler.get(duty_id)
        if job is None or job.kind != DUTY_KIND:
            raise DutyNotFound(duty_id)
        return job
