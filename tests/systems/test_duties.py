"""Scheduled duties in the roster (issue #59).

- the engine scheduler: schedules, one timer for two consumers, missed-run
  policy at boot, a failing consumer
- duty rows: idle with next run + run now, engine-wide (every session), run
  mirrored, debounced against overlap, persisted across restarts
Design: docs/automations/duties-and-actions.md.
"""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from api import ApiRuntime, create_v1_router, install_error_handlers
from api.duties import DUTY_SESSION_ID, CreateDutyBody
from config.engine_settings import EngineSettings
from scheduler import FireReason, Schedule, Scheduler
from scheduler.schedule import local_hhmm, parse_iso, to_iso

SESSION = "66666666-6666-6666-6666-666666666666"
OTHER_SESSION = "77777777-7777-7777-7777-777777777777"


def local(year: int, month: int, day: int, hour: int, minute: int = 0) -> datetime:
    """An aware datetime for a local wall-clock time (the machine's timezone)."""
    return datetime(year, month, day, hour, minute).astimezone()


class FakeClock:
    def __init__(self, start: datetime) -> None:
        self.now = start

    def __call__(self) -> datetime:
        return self.now.astimezone(timezone.utc)


def daily(at: str) -> Schedule:
    return Schedule(kind="daily", at=at)


def next_day(earlier: str, later: str) -> bool:
    """``later`` is the same local wall time one calendar day after ``earlier``
    (not 24h: a daily slot follows daylight-saving changes)."""
    a, b = parse_iso(earlier).astimezone(), parse_iso(later).astimezone()
    return b.date() == a.date() + timedelta(days=1) and (b.hour, b.minute) == (a.hour, a.minute)


# ---------------------------------------------------------------------------
# Schedules
# ---------------------------------------------------------------------------


def test_daily_schedule_is_local_time_and_rolls_to_tomorrow():
    schedule = daily("07:00")
    assert schedule.next_after(local(2026, 12, 4, 6, 0)) == local(2026, 12, 4, 7, 0)
    # at the slot itself the next one is tomorrow: a slot never fires twice
    assert schedule.next_after(local(2026, 12, 4, 7, 0)) == local(2026, 12, 5, 7, 0)
    assert schedule.next_after(local(2026, 12, 4, 23, 30)) == local(2026, 12, 5, 7, 0)
    assert schedule.next_after(local(2026, 12, 4, 6, 0)).tzinfo == timezone.utc
    assert schedule.describe() == "daily at 07:00"


def test_once_schedule_ends_after_its_slot():
    at = to_iso(local(2026, 12, 5, 9, 0))
    schedule = Schedule(kind="once", at=at)
    assert schedule.next_after(local(2026, 12, 4, 9, 0)) == local(2026, 12, 5, 9, 0)
    assert schedule.next_after(local(2026, 12, 5, 9, 0)) is None


@pytest.mark.parametrize("raw", [
    {"kind": "daily", "at": "7:00"},
    {"kind": "daily", "at": "24:00"},
    {"kind": "once", "at": "tomorrow morning"},
    {"kind": "weekly", "at": "07:00"},
    {"kind": "daily", "at": "07:00", "every": 2},
])
def test_invalid_schedules_are_rejected(raw):
    with pytest.raises(ValidationError):
        Schedule.model_validate(raw)


# ---------------------------------------------------------------------------
# The scheduler: one timer, two consumers
# ---------------------------------------------------------------------------


@pytest.fixture()
def scheduler(repos):
    clock = FakeClock(local(2026, 12, 4, 6, 0))
    return Scheduler(repos, clock=clock), clock


def test_tick_fires_a_due_job_once_and_advances_it(scheduler):
    sched, clock = scheduler
    fires: list[Any] = []
    sched.register("duty", fires.append)
    job = sched.add("duty", "morning-brief", daily("07:00"))
    assert parse_iso(job.next_run_at) == local(2026, 12, 4, 7, 0)

    assert sched.tick() == []
    clock.now = local(2026, 12, 4, 7, 0)
    sched.tick()
    clock.now = local(2026, 12, 4, 7, 0) + timedelta(seconds=5)
    sched.tick()

    assert [(f.reason, f.slot) for f in fires] == [(FireReason.due, job.next_run_at)]
    assert parse_iso(sched.get(job.job_id).next_run_at) == local(2026, 12, 5, 7, 0)


def test_one_scheduler_serves_two_consumers(scheduler):
    """Duties and reminders (#64) share one timer; each hears its own kind."""
    sched, clock = scheduler
    duties: list[Any] = []
    reminders: list[Any] = []
    sched.register("duty", duties.append)
    sched.register("reminder", reminders.append)
    with pytest.raises(ValueError):
        sched.register("duty", duties.append)

    duty = sched.add("duty", "nightly-sync", daily("07:00"))
    reminder = sched.add("reminder", "stand up",
                         Schedule(kind="once", at=to_iso(local(2026, 12, 4, 6, 30))))
    orphan = sched.add("monitor", "nobody consumes this", daily("06:10"))

    clock.now = local(2026, 12, 4, 6, 30)
    sched.tick()
    clock.now = local(2026, 12, 4, 7, 0)
    sched.tick()

    assert [f.job.job_id for f in duties] == [duty.job_id]
    assert [f.job.job_id for f in reminders] == [reminder.job_id]
    assert sched.get(reminder.job_id).next_run_at is None  # a once job is spent
    # a kind with no consumer waits: never fired, never spins the loop
    assert sched.get(orphan.job_id).next_run_at == orphan.next_run_at
    assert sched.seconds_until_next() > 0


def test_missed_slots_follow_the_policy_once_at_boot(scheduler):
    sched, clock = scheduler
    fires: list[Any] = []
    sched.register("duty", fires.append)
    run = sched.add("duty", "morning-brief", daily("07:00"), missed_run="run_on_boot")
    skip = sched.add("duty", "nightly-sync", daily("07:00"))
    assert skip.missed_run == "skip"

    clock.now = local(2026, 12, 7, 9, 0)  # the engine was off for three slots
    sched.catch_up()

    assert {f.job.job_id: f.reason for f in fires} == {
        run.job_id: FireReason.missed, skip.job_id: FireReason.skipped}
    for job_id in (run.job_id, skip.job_id):
        assert parse_iso(sched.get(job_id).next_run_at) == local(2026, 12, 8, 7, 0)
    assert sched.tick() == []  # three missed slots collapsed into one


def test_a_failing_consumer_cannot_refire_or_stop_the_timer(scheduler, repos):
    sched, clock = scheduler

    def broken(fire):
        raise RuntimeError("boom")

    sched.register("duty", broken)
    job = sched.add("duty", "morning-brief", daily("07:00"))
    clock.now = local(2026, 12, 4, 7, 0)
    sched.tick()
    assert sched.tick() == []
    after = sched.get(job.job_id)
    assert after.last_status == "error"
    assert "boom" in after.last_note
    assert parse_iso(after.next_run_at) == local(2026, 12, 5, 7, 0)


async def test_the_loop_fires_on_time_and_wakes_for_new_jobs(repos):
    sched = Scheduler(repos)
    fired = asyncio.Event()
    sched.register("reminder", lambda fire: fired.set())
    await sched.start()
    try:
        # added after start: wake() re-plans the sleep
        soon = datetime.now(timezone.utc) + timedelta(seconds=1)
        sched.add("reminder", "soon", Schedule(kind="once", at=to_iso(soon)))
        await asyncio.wait_for(fired.wait(), timeout=5)
    finally:
        await sched.stop()


# ---------------------------------------------------------------------------
# Duty rows over the v1 API
# ---------------------------------------------------------------------------


def _client(runtime: ApiRuntime) -> TestClient:
    app = FastAPI()
    app.include_router(create_v1_router(lambda: runtime))
    install_error_handlers(app)
    return TestClient(app)


@pytest.fixture()
def runtime(tmp_path):
    rt = ApiRuntime.build(EngineSettings.for_test(tmp_path, ui_ack_timeout_seconds=0.5))
    try:
        yield rt
    finally:
        rt.engine.close()


@pytest.fixture()
def client(runtime):
    with _client(runtime) as test_client:
        yield test_client


def _create(client: TestClient, **overrides: Any) -> dict[str, Any]:
    body = {"label": "morning-brief", "request": "run system diagnostics",
            "schedule": {"kind": "daily", "at": "08:00"}, **overrides}
    response = client.post("/api/v1/duties", json=body)
    assert response.status_code == 201, response.text
    return response.json()["duty"]


def _roster(client: TestClient, session_id: str = SESSION) -> dict[str, dict[str, Any]]:
    response = client.get("/api/v1/agents", params={"session_id": session_id})
    assert response.status_code == 200
    return {agent["agent_id"]: agent for agent in response.json()["agents"]}


def _poll(client: TestClient, agent_id: str, check, seconds: float = 10) -> dict[str, Any]:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        row = _roster(client).get(agent_id)
        if row is not None and check(row):
            return row
        time.sleep(0.02)
    raise AssertionError(f"{agent_id} never matched: {_roster(client).get(agent_id)}")


def test_a_duty_is_an_idle_row_with_its_next_run_in_every_session(client):
    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as mine, \
            client.websocket_connect(f"/api/v1/ws?session_id={OTHER_SESSION}") as theirs:
        duty = _create(client)
        heard = [mine.receive_json(), theirs.receive_json()]

    agent_id = f"duty:{duty['duty_id']}"
    assert duty["agent_id"] == agent_id
    assert duty["missed_run"] == "skip"  # the default never surprises a boot
    for event in heard:
        assert event["type"] == "agent.updated"
        assert event["data"]["agent_id"] == agent_id
        assert event["run_id"] is None
    assert {event["session_id"] for event in heard} == {SESSION, OTHER_SESSION}

    for session_id in (SESSION, OTHER_SESSION):
        row = _roster(client, session_id)[agent_id]
        assert row["role"] == "duty"
        assert row["label"] == "morning-brief"
        assert row["status"] == "idle"
        assert row["owner_run_id"] is None
        assert row["last_activity"] == "daily at 08:00"
        assert row["duty"] == {
            "duty_id": duty["duty_id"], "schedule": {"kind": "daily", "at": "08:00"},
            "missed_run": "skip", "next_run_at": duty["next_run_at"], "last_run_at": None,
        }
    assert parse_iso(duty["next_run_at"]).astimezone().strftime("%H:%M") == "08:00"
    assert client.get("/api/v1/duties").json()["duties"] == [duty]


def test_run_now_runs_the_request_and_the_row_returns_to_idle(client):
    duty = _create(client)
    agent_id = duty["agent_id"]

    response = client.post(f"/api/v1/agents/{agent_id}/run_now")
    assert response.status_code == 202, response.text
    run = response.json()["run"]
    assert run["session_id"] == DUTY_SESSION_ID
    assert run["source"] == "ui"

    row = _poll(client, agent_id, lambda r: r["status"] == "idle")
    assert row["owner_run_id"] == run["run_id"]
    assert row["last_activity"].startswith("last run done: ")
    assert row["duty"]["last_run_at"] is not None
    assert row["duty"]["next_run_at"] == duty["next_run_at"]  # run now keeps the schedule
    # the duty's run belongs to the engine session, not to the shell's
    assert f"supervisor:{run['run_id']}" not in _roster(client)
    stored = client.get("/api/v1/duties").json()["duties"][0]
    assert stored["last_status"] == "done"


def test_overlapping_runs_are_debounced(client, runtime):
    duty = _create(client, label="browser", request="open browser")
    agent_id = duty["agent_id"]
    run_id = client.post(f"/api/v1/agents/{agent_id}/run_now").json()["run"]["run_id"]
    row = _poll(client, agent_id, lambda r: r["status"] == "waiting")
    assert row["last_activity"].startswith("Allow open_application")
    # the row's `open` reads the interrupt from its run
    interrupt = client.get(f"/api/v1/agent/runs/{row['owner_run_id']}").json()["interrupt"]
    assert interrupt["kind"] == "confirm"

    again = client.post(f"/api/v1/agents/{agent_id}/run_now")
    assert again.status_code == 409
    assert "already running" in again.json()["error"]["message"]

    # its slot comes due while the run still waits: skipped, not stacked
    clock = FakeClock(parse_iso(duty["next_run_at"]))
    runtime.scheduler._clock = clock  # noqa: SLF001 - time travel for the test
    client.portal.call(runtime.scheduler.tick)
    row = _roster(client)[agent_id]
    assert row["status"] == "waiting"
    assert row["owner_run_id"] == run_id
    assert row["last_activity"].startswith("skipped ")

    client.post(f"/api/v1/agent/runs/{run_id}/resume", json={"resume": "no"})
    row = _poll(client, agent_id, lambda r: r["status"] == "error")
    assert row["last_activity"].startswith("last run failed: ")
    # a failed duty can run again
    assert client.post(f"/api/v1/agents/{agent_id}/run_now").status_code == 202


def test_a_due_slot_starts_a_scheduled_run(client, runtime):
    duty = _create(client)
    runtime.scheduler._clock = FakeClock(parse_iso(duty["next_run_at"]))  # noqa: SLF001
    fires = client.portal.call(runtime.scheduler.tick)
    assert [fire.reason for fire in fires] == [FireReason.due]

    row = _poll(client, duty["agent_id"], lambda r: r["status"] == "idle"
                and r["owner_run_id"] is not None)
    assert runtime.runs.get(row["owner_run_id"]).source == "schedule"
    assert next_day(duty["next_run_at"], row["duty"]["next_run_at"])


def test_a_duty_that_asks_a_question_is_stopped_with_the_reason(client):
    duty = _create(client, label="vague", request="do it")  # too vague: the graph asks
    client.post(f"/api/v1/agents/{duty['agent_id']}/run_now")
    row = _poll(client, duty["agent_id"], lambda r: r["status"] == "error")
    assert row["last_activity"].startswith("last run stopped: it asked a question")
    run = client.get(f"/api/v1/agent/runs/{row['owner_run_id']}").json()
    assert run["status"] == "cancelled"


def test_duty_rows_refuse_other_verbs_and_unknown_duties(client):
    duty = _create(client)
    for verb in ("pause", "resume", "cancel", "retry"):
        response = client.post(f"/api/v1/agents/{duty['agent_id']}/{verb}")
        assert response.status_code == 409, verb
        assert "run_now" in response.json()["error"]["message"]
    assert client.patch("/api/v1/duties/nope", json={"missed_run": "skip"}).status_code == 404
    assert client.delete("/api/v1/duties/nope").status_code == 404
    bad = client.post("/api/v1/duties", json={
        "label": "x", "request": "y", "schedule": {"kind": "daily", "at": "25:00"}})
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "INVALID_INPUT"


def test_missed_run_policy_is_configurable_and_a_duty_can_be_removed(client):
    duty = _create(client)
    response = client.patch(f"/api/v1/duties/{duty['duty_id']}", json={
        "missed_run": "run_on_boot", "schedule": {"kind": "daily", "at": "21:30"}})
    assert response.status_code == 200, response.text
    changed = response.json()["duty"]
    assert changed["missed_run"] == "run_on_boot"
    row = _roster(client)[duty["agent_id"]]
    assert row["duty"]["missed_run"] == "run_on_boot"
    assert row["duty"]["next_run_at"] == changed["next_run_at"]
    assert local_hhmm(changed["next_run_at"]) == "21:30"
    assert row["last_activity"] == "daily at 21:30"

    with client.websocket_connect(f"/api/v1/ws?session_id={SESSION}") as ws:
        assert client.delete(f"/api/v1/duties/{duty['duty_id']}").status_code == 200
        closing = ws.receive_json()
    assert closing["data"]["status"] == "done"
    assert closing["data"]["last_activity"] == "duty removed"
    assert duty["agent_id"] not in _roster(client)
    assert client.get("/api/v1/duties").json()["duties"] == []


# ---------------------------------------------------------------------------
# Restarts
# ---------------------------------------------------------------------------


async def test_duty_rows_persist_and_missed_slots_follow_their_policy(tmp_path):
    settings = EngineSettings.for_test(tmp_path, ui_ack_timeout_seconds=0.5)
    first = ApiRuntime.build(settings)
    on_boot = first.duties.create(CreateDutyBody(
        label="morning-brief", request="run system diagnostics",
        schedule=daily("07:00"), missed_run="run_on_boot"))
    skipped = first.duties.create(CreateDutyBody(
        label="nightly-sync", request="run system diagnostics", schedule=daily("07:00")))
    await first.aclose()

    second = ApiRuntime.build(settings)
    try:
        # the rows come back from storage before anything runs
        for duty in (on_boot, skipped):
            row = second.roster.get(duty["agent_id"])
            assert row["status"] == "idle"
            assert row["duty"]["next_run_at"] == duty["next_run_at"]

        # the engine was off over the slot: boot applies each duty's policy
        second.scheduler._clock = FakeClock(  # noqa: SLF001
            parse_iso(on_boot["next_run_at"]) + timedelta(hours=2))
        await second.start()

        row = second.roster.get(skipped["agent_id"])
        assert row["status"] == "idle"
        assert row["last_activity"] == (
            f"missed {local_hhmm(skipped['next_run_at'])} while the engine was off: skipped")
        assert row["owner_run_id"] is None

        row = second.roster.get(on_boot["agent_id"])
        assert row["status"] == "running"
        assert row["last_activity"].startswith("missed while the engine was off, started on boot")
        run = second.runs.get(row["owner_run_id"])
        assert run.source == "schedule"
        for _ in range(500):
            if second.roster.get(on_boot["agent_id"])["status"] == "idle":
                break
            await asyncio.sleep(0.02)
        assert second.roster.get(on_boot["agent_id"])["last_activity"].startswith("last run done")
        for duty in (on_boot, skipped):
            assert next_day(duty["next_run_at"],
                            second.roster.get(duty["agent_id"])["duty"]["next_run_at"])
    finally:
        await second.aclose()

    # the outcome is durable too: a third boot shows the same last word
    third = ApiRuntime.build(settings)
    try:
        assert third.roster.get(skipped["agent_id"])["last_activity"].startswith("missed ")
        assert third.roster.get(on_boot["agent_id"])["last_activity"].startswith("last run done")
    finally:
        third.engine.close()
