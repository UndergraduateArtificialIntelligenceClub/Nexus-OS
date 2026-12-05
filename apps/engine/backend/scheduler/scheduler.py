"""The engine scheduler (issue #59): one timer, every consumer.

The shell never owns timers (concepts.md Q3). Scheduled work lives in the
``scheduled_jobs`` table, so it survives restarts, and one asyncio loop in
the engine process fires it. Consumers register by job ``kind``:

- ``duty`` (``api/duties.py``): a roster duty starts an ordinary run through
  the main graph. The scheduler decides *when*, never *how*, so there is
  still one orchestrator (docs/AI-Core/08-task-runtime.md).
- the reminders runtime (#64) registers its own kind on this same scheduler.

The scheduler owns ``next_run_at``; consumers own what happened
(``last_run_at`` / ``last_status`` / ``last_note`` through ``record``).

Missed slots - the engine was off when a job came due - follow the job's
``missed_run`` policy once at boot: ``run_on_boot`` fires the job now,
``skip`` moves on to the next slot. Several missed slots of one job collapse
into one, and the consumer hears about a skipped slot too, so its row can say
so. Full design: docs/automations/duties-and-actions.md.
"""

from __future__ import annotations

import asyncio
import json
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Callable, Optional
from uuid import uuid4

from scheduler.schedule import Schedule, parse_iso, to_iso

MISSED_RUN_POLICIES = ("run_on_boot", "skip")
# The loop re-reads the wall clock at least this often, so a machine that
# slept or a clock that jumped is noticed without waiting for a long timer.
_MAX_SLEEP_SECONDS = 30.0
_NOTE_CHARS = 200


class FireReason(str, Enum):
    due = "due"  # on time, or late while the engine was running
    missed = "missed"  # passed while the engine was off; policy run_on_boot
    skipped = "skipped"  # passed while the engine was off; policy skip: nothing runs


@dataclass(frozen=True)
class ScheduledJob:
    job_id: str
    kind: str
    label: str
    schedule: Schedule
    missed_run: str
    payload: dict[str, Any]
    next_run_at: Optional[str]
    last_run_at: Optional[str]
    last_status: Optional[str]
    last_note: Optional[str]
    created_at: str
    updated_at: str

    @classmethod
    def from_row(cls, row: dict[str, Any]) -> "ScheduledJob":
        return cls(
            job_id=row["job_id"],
            kind=row["kind"],
            label=row["label"],
            schedule=Schedule.model_validate_json(row["schedule"]),
            missed_run=row["missed_run"],
            payload=json.loads(row["payload"] or "{}"),
            next_run_at=row["next_run_at"],
            last_run_at=row["last_run_at"],
            last_status=row["last_status"],
            last_note=row["last_note"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )


@dataclass(frozen=True)
class Fire:
    """One slot handed to a consumer. ``job`` is already advanced to its next
    slot; ``slot`` is the one this fire is for (UTC ISO)."""

    job: ScheduledJob
    reason: FireReason
    slot: str


FireHandler = Callable[[Fire], None]


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class Scheduler:
    def __init__(self, repos: Any, clock: Callable[[], datetime] = utc_now) -> None:
        self._repos = repos
        self._store = repos.scheduled_jobs
        self._clock = clock
        self._handlers: dict[str, FireHandler] = {}
        self._task: Optional[asyncio.Task[None]] = None
        self._wake: Optional[asyncio.Event] = None

    # ------------------------------------------------------------------
    # Consumers
    # ------------------------------------------------------------------

    def register(self, kind: str, handler: FireHandler) -> None:
        """One consumer per kind. Jobs of a kind nobody consumes wait."""
        if kind in self._handlers:
            raise ValueError(f"scheduler kind {kind!r} already has a consumer")
        self._handlers[kind] = handler
        self.wake()

    # ------------------------------------------------------------------
    # Jobs
    # ------------------------------------------------------------------

    def add(self, kind: str, label: str, schedule: Schedule, *,
            missed_run: str = "skip", payload: Optional[dict[str, Any]] = None) -> ScheduledJob:
        _check_policy(missed_run)
        now = self._clock()
        first = schedule.next_after(now)
        if first is None:
            raise ValueError("the schedule has no slot in the future")
        job_id = uuid4().hex[:12]
        stamp = to_iso(now)
        self._store.create({
            "job_id": job_id, "kind": kind, "label": label,
            "schedule": schedule.model_dump_json(), "missed_run": missed_run,
            "payload": json.dumps(payload or {}), "next_run_at": to_iso(first),
            "last_run_at": None, "last_status": None, "last_note": None,
            "created_at": stamp, "updated_at": stamp,
        })
        self.wake()
        return self._require(job_id)

    def get(self, job_id: str) -> Optional[ScheduledJob]:
        row = self._store.get(job_id)
        return ScheduledJob.from_row(row) if row is not None else None

    def list(self, kind: Optional[str] = None) -> list[ScheduledJob]:
        return [ScheduledJob.from_row(row) for row in self._store.list(kind)]

    def update(self, job_id: str, *, schedule: Optional[Schedule] = None,
               missed_run: Optional[str] = None) -> ScheduledJob:
        """A new schedule starts from its next future slot."""
        self._require(job_id)
        fields: dict[str, Any] = {}
        if missed_run is not None:
            _check_policy(missed_run)
            fields["missed_run"] = missed_run
        if schedule is not None:
            following = schedule.next_after(self._clock())
            if following is None:
                raise ValueError("the schedule has no slot in the future")
            fields["schedule"] = schedule.model_dump_json()
            fields["next_run_at"] = to_iso(following)
        if fields:
            self._store.update(job_id, **fields)
            self.wake()
        return self._require(job_id)

    def remove(self, job_id: str) -> None:
        self._store.delete(job_id)
        self.wake()

    def record(self, job_id: str, *, last_run_at: Optional[str] = None,
               last_status: Optional[str] = None, last_note: Optional[str] = None) -> None:
        """Consumer-owned facts about the job's last run."""
        fields: dict[str, Any] = {"last_run_at": last_run_at, "last_status": last_status,
                                  "last_note": last_note[:_NOTE_CHARS] if last_note else None}
        fields = {name: value for name, value in fields.items() if value is not None}
        if fields:
            self._store.update(job_id, **fields)

    # ------------------------------------------------------------------
    # Timing
    # ------------------------------------------------------------------

    def catch_up(self) -> list[Fire]:
        """Boot: every job that came due while the engine was off follows
        its missed-run policy, once."""
        now = self._clock()
        return [
            self._fire(job, FireReason.missed if job.missed_run == "run_on_boot"
                       else FireReason.skipped, now)
            for job in self._due(now)
        ]

    def tick(self) -> list[Fire]:
        """Fire every job that is due now."""
        now = self._clock()
        return [self._fire(job, FireReason.due, now) for job in self._due(now)]

    def seconds_until_next(self) -> float:
        upcoming = [parse_iso(job.next_run_at) for job in self._consumed() if job.next_run_at]
        if not upcoming:
            return _MAX_SLEEP_SECONDS
        wait = (min(upcoming) - self._clock()).total_seconds()
        return max(0.0, min(_MAX_SLEEP_SECONDS, wait))

    async def start(self) -> None:
        """Catch up on missed slots, then keep firing until ``stop``."""
        if self._task is not None:
            return
        self._wake = asyncio.Event()
        self.catch_up()
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    def wake(self) -> None:
        """Jobs changed: re-plan the next sleep."""
        if self._wake is not None:
            self._wake.set()

    async def _loop(self) -> None:
        assert self._wake is not None
        while True:
            self._wake.clear()
            self.tick()
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout=self.seconds_until_next())

    # ------------------------------------------------------------------
    # Internals
    # ------------------------------------------------------------------

    def _consumed(self) -> list[ScheduledJob]:
        return [job for job in self.list() if job.kind in self._handlers]

    def _due(self, now: datetime) -> list[ScheduledJob]:
        return [job for job in self._consumed()
                if job.next_run_at is not None and parse_iso(job.next_run_at) <= now]

    def _fire(self, job: ScheduledJob, reason: FireReason, now: datetime) -> Fire:
        # Advance first: a consumer that fails cannot make the same slot fire
        # twice. Late or missed slots collapse into this one fire.
        following = job.schedule.next_after(now)
        self._store.update(job.job_id, next_run_at=to_iso(following) if following else None)
        fire = Fire(job=self._require(job.job_id), reason=reason, slot=job.next_run_at or "")
        self._repos.audit_event("schedule_fired", detail={
            "job_id": job.job_id, "kind": job.kind, "reason": reason.value, "slot": fire.slot,
        })
        try:
            self._handlers[job.kind](fire)
        except Exception as error:  # a consumer bug must not stop the timer
            self.record(job.job_id, last_status="error", last_note=f"consumer failed: {error}")
            self._repos.audit_event("schedule_consumer_failed", detail={
                "job_id": job.job_id, "kind": job.kind, "error": str(error),
            })
        return fire

    def _require(self, job_id: str) -> ScheduledJob:
        job = self.get(job_id)
        if job is None:
            raise KeyError(job_id)
        return job


def _check_policy(missed_run: str) -> None:
    if missed_run not in MISSED_RUN_POLICIES:
        raise ValueError(f"missed_run must be one of {MISSED_RUN_POLICIES}")
