# Duties and actions (agents manager + automations)

Status: **implemented** (issue #59, Level 3 MVP slice). This is the one shared
doc that [concepts.md](../agents-manager/concepts.md) §3 asked for: the place
where the Agents Manager and the Automations runtime meet.

- Scheduler: `apps/engine/backend/scheduler/` (`schedule.py`, `scheduler.py`)
- Duties: `apps/engine/backend/api/duties.py`; roster rows in `api/agents.py`;
  the `run_now` verb in `api/commands.py`; REST in `api/routes.py`
- Storage: `scheduled_jobs` in `modules/storage/schema.sql`
- Shell: duty rows in `internal-apps/agents-manager/frontend/src/` (`roster.ts`,
  `App.tsx`); wire types `DutyInfo` / `DutySchedule` in `types/agentEvents.ts`
- Tests: `tests/systems/test_duties.py`; `roster.test.ts` and `App.test.tsx`

## 1. Decisions

| Question | Decision |
|---|---|
| Who owns timers? (concepts.md Q3) | **The engine.** The shell never owns a timer, so duties fire whether or not a shell window is open. |
| How many schedulers? | **One**, shared by every consumer. A consumer registers by job `kind`. Duties are the first consumer; the reminders runtime (#64) is the second. |
| What runs when a duty is due? | **An ordinary run** with the duty's request text, through the main graph. The scheduler decides *when*, never *how*, so there is still one orchestrator (docs/AI-Core/08-task-runtime.md). Policy, approvals and the execution gateway apply exactly as they do to a typed request. |
| Where do agent actions live? (the deferred `actions?` hook in `apps/types.ts`) | **In the engine's tool registry, not in `AppDef`.** See §5. |

## 2. The scheduler

### Jobs

One row per job in `scheduled_jobs`. Jobs survive restarts.

| Column | Owner | Meaning |
|---|---|---|
| `job_id`, `kind`, `label` | creator | `kind` names the consumer (`duty`) |
| `schedule` | creator | JSON, see below |
| `missed_run` | creator | `run_on_boot` or `skip` (default) |
| `payload` | consumer | JSON the consumer owns (a duty keeps `{"request": "..."}`) |
| `next_run_at` | scheduler | UTC ISO; `NULL` when nothing is left (a spent `once` job) |
| `last_run_at`, `last_status`, `last_note` | consumer | What happened, written through `Scheduler.record()` |

### Schedules

| Shape | Meaning |
|---|---|
| `{"kind": "daily", "at": "07:00"}` | Every day at `HH:MM` **local** time. The engine and the shell share the machine's timezone; the slot follows daylight-saving changes |
| `{"kind": "once", "at": "2026-12-05T09:00:00Z"}` | One instant (ISO 8601; no offset means local time). Reminders need this shape |

Anything else is rejected at the boundary (`400 INVALID_INPUT`).

### Timing

- One asyncio loop in the engine process (`ApiRuntime.start()`, called from
  `main.py`'s lifespan). It sleeps until the next due job, at most 30 s, so a
  machine that slept or a clock that jumped is noticed. Adding or changing a
  job wakes it.
- A due job is advanced to its next slot **before** its consumer runs, so a
  consumer that fails cannot make the same slot fire twice. A consumer error
  is recorded on the job (`last_status: error`) and the timer keeps going.
- Slots that passed while the engine was running late (a busy loop, a short
  sleep) fire once, late.
- Every fire is audited (`schedule_fired`, with `job_id`, `kind`, `reason`,
  `slot`).

### Missed runs (the engine was off)

At boot, every job whose slot passed while the engine was off follows its
`missed_run` policy **once**:

| Policy | What happens | Consumer hears |
|---|---|---|
| `run_on_boot` | The job fires now | `reason: missed` |
| `skip` (default) | Nothing runs; the job moves to its next slot | `reason: skipped` |

Several missed slots of one job collapse into one. The default is `skip`, so a
boot never surprises the user with work they did not see coming.

### Consumers: how #64 plugs in

```python
scheduler.register("reminder", on_fire)          # once per kind
scheduler.add("reminder", title, Schedule(kind="once", at=due_iso))

def on_fire(fire: Fire) -> None:                 # fire.job, fire.reason, fire.slot
    ...                                          # deliver: widget/notification + TTS
    scheduler.record(fire.job.job_id, last_run_at=..., last_status="delivered")
```

Jobs of a kind that has no consumer wait untouched (they never fire and never
spin the loop), so a reminder created before its consumer exists is not lost.
`reminder_create` (wave 1) does not persist anything yet; wiring it to
`scheduler.add` is part of #64.

## 3. Duties

A duty is a **request plus a schedule**: "give me my morning brief" daily at
08:00. It is a scheduler job of kind `duty`.

### REST

| Method | Path | Body | Returns |
|---|---|---|---|
| `GET` | `/api/v1/duties` | – | `{duties: [Duty]}` |
| `POST` | `/api/v1/duties` | `{label (1-60), request (1-4000), schedule, missed_run?}` | `201 {duty}` |
| `PATCH` | `/api/v1/duties/{duty_id}` | `{schedule?, missed_run?}` | `{duty}`; a new schedule starts from its next future slot |
| `DELETE` | `/api/v1/duties/{duty_id}` | – | `{duty}` as it was; a run already going finishes as an ordinary run |
| `POST` | `/api/v1/agents/duty:{duty_id}/run_now` | – | `202 {verb, agent_id, run}`; `409` while its run is still going |

`Duty`: `duty_id`, `agent_id`, `label`, `request`, `schedule`, `missed_run`,
`next_run_at`, `last_run_at`, `last_status` (`done` / `cancelled` / `error`),
`last_note`, `created_at`.

### The roster row

Each duty is one **engine-wide** row: it belongs to no session, so every
session's `GET /api/v1/agents` lists it and every open socket hears its
`agent.updated`. The identity is the usual one
([agent-identity.md](../agents-manager/agent-identity.md)) plus a `duty` field:

```json
{
  "agent_id": "duty:3f2a9c1d0b7e",
  "role": "duty",
  "label": "morning-brief",
  "status": "idle",
  "since": "2026-12-04T13:00:00Z",
  "owner_run_id": null,
  "last_activity": "daily at 08:00",
  "updated_at": "2026-12-04T13:00:00Z",
  "duty": {
    "duty_id": "3f2a9c1d0b7e",
    "schedule": {"kind": "daily", "at": "08:00"},
    "missed_run": "skip",
    "next_run_at": "2026-12-05T14:00:00Z",
    "last_run_at": null
  }
}
```

`owner_run_id` is the duty's latest run (`null` before the first one), so the
row's `open` verb reads and answers that run's interrupt like any other row.

| Moment | Status | `last_activity` |
|---|---|---|
| Created, or between runs | `idle` | `daily at 08:00`, then the last outcome |
| Its run starts | `running` | `started on schedule: <request>` / `started by run now: ...` / `missed while the engine was off, started on boot: ...` |
| Its run asks for approval | `waiting` | the approval summary (answer through `open`) |
| Its run ends: done / cancelled | `idle` | `last run done: <response>` / `last run cancelled` |
| Its run failed | `error` | `last run failed: <message>` |
| Its run asked a clarify question | `error` | `last run stopped: it asked a question - <question>` |
| A slot came due during its run | unchanged | `skipped HH:MM: the last run is still going` |
| A slot was missed with `skip` | unchanged | `missed HH:MM while the engine was off: skipped` |
| Removed | `done`, then gone | `duty removed` |

The last outcome is stored on the job, so after a restart a duty row comes
back with it (`idle`, or `error` if its last run failed), its schedule and its
next run. Runs themselves are in memory: a run still going at shutdown is not
resumed.

### Verbs

| Status | Verbs |
|---|---|
| `idle`, `error` | `run_now`: starts the duty's request as a new run (source `ui`) |
| `waiting` | `open` (the run's interrupt) |
| `running` | none: the run is going, and a second one would overlap |

Every other verb on a duty row is a typed `409`.

### Runs

- **Session.** Duty runs belong to the engine, not to a shell page, so they
  use one engine-owned session (`DUTY_SESSION_ID`). Their supervisor and task
  rows stay in that session; the shell sees the duty row, which mirrors the
  run's supervisor.
- **Source.** A scheduled fire starts the run with `source: "schedule"` (new
  wire value); `run_now` uses `ui`.
- **Debounce.** One run per duty at a time. A slot that comes due while the
  duty's last run is still going is dropped, not queued, and the row says so;
  `run_now` answers `409`. Waiting runs cannot block a duty forever: unanswered
  approvals follow the interrupt timeout policy (#58).
- **Clarify questions.** Nobody can answer a clarify question in the duty
  session: the orb speaks for a shell session, and the roster is not a chat
  surface. A duty run that asks one is cancelled, and the row turns `error`
  with the question, so the user can reword the duty.
- **Desktop actions.** No shell listens on the duty session, so a duty run's
  `ui.command` work (open an app, tidy the desktop) fails closed with
  `TOOL_UNAVAILABLE`: the side effect provably did not start.

## 4. Shell

- Duty rows come after the runs, in creation order, as standing rows (not
  indented under a run).
- An idle duty's time cell says when it runs next (`next 08:00`,
  `next Sat 08:00`), not how long it has idled.
- The detail pane shows its schedule, next run, missed-run policy and last run.
- **The roster does not configure duties.** It is not an engine settings page
  (concepts.md §5): no inputs, no switches. Duties are created and changed
  through `/api/v1/duties`.

## 5. Agent actions: the `apps/types.ts` hook

`AppDef` carried a deferred comment: `actions?: AgentAction[]`, apps declaring
agent actions "after the Automations design". **Decision: apps do not declare
agent actions.**

- An action the agent can take is an engine **tool**: a typed entry in
  `agent/tools/registry.py`, gated by policy, executed only by the execution
  gateway, with a receipt. App-side declarations would be a second action
  registry that the policy and the gateway cannot see.
- Shell-side effects stay what they are today: `ui.command` actions
  (`api/ui_bridge.py` `NATIVE_TO_UI`), backed by registry tools with a
  `native_command_id`. To make an app controllable, add a tool and one
  mapping line, not an `AppDef` field.
- Scheduled or delegated work is a **duty**: a request on the scheduler that
  runs through the graph like any other.

`apps/types.ts` now points here instead of carrying the hook.

## 6. Limits and follow-ups

- **No UI to create duties.** REST only. A `duty_create` tool (so the orb can
  take "every morning at 8, brief me") is the natural next step; it would be a
  policy-gated tool like any other.
- **No `cancel` on a running duty row.** The run is bounded (tool timeouts,
  approval expiry); cancelling it from the roster is a follow-up.
- **Schedules are `daily` and `once` only.** Weekdays, intervals and cron-like
  rules are not in this slice.
- **Missed-run policy is per duty.** There is no global default setting yet.
- **CORS** allows `GET/POST/PUT/PATCH`; a shell UI that deletes duties would
  need `DELETE` added.
- **Delegation and per-agent permissions** (the rest of Level 3) are #61.
