# Agent identity contract (engine)

Status: **implemented** (issue #54). Answers Q1 of [concepts.md](concepts.md).

Every agent the engine runs has a stable identity and an honest status, so
any UI (the roster widget, #55; orb dressing, #56) can answer *"what is this
agent doing, for whom, since when?"*.

- Code: `apps/engine/backend/api/agents.py` (`AgentRoster`), wired in
  `api/runs.py` and `api/routes.py`; wire vocabulary in `api/events.py`.
- TypeScript mirror: `AgentIdentity`, `AgentStatus` and `AgentUpdatedEvent` in
  `apps/shell/frontend/src/types/agentEvents.ts`; `engineClient.listAgents()`.
- Tests: `tests/systems/test_agents_api.py`.
- Consumer: the roster widget, [roster-widget.md](roster-widget.md).

## Which agents exist

Each `/api/v1` run produces:

| Agent | `agent_id` | `role` | `label` |
|---|---|---|---|
| The main graph working on the run (every route, including fast and clarify) | `supervisor:<run_id>` | `supervisor` | `supervisor` |
| One bounded worker pass per task packet | the task id (`task:<request_id>:...`) | the packet's `assigned_to`: `discovery`, `knowledge`, `desktop`, `recipe` | the task objective (max 60 chars) |

A run that continues after a clarify answer keeps the same `run_id`, so new
task agents from the follow-up request still have the same `owner_run_id`.

Scheduled duties (#59) add one standing row per duty: `agent_id`
`duty:<duty_id>`, `role` `duty`, `label` the duty's name. It belongs to no
session and no single run: `owner_run_id` is its latest run (`null` before the
first), and the row carries a `duty` object (schedule, next run, missed-run
policy, last run). Statuses and words: [duties-and-actions.md](../automations/duties-and-actions.md) §3.

## Shape

Sent as `agent.updated` data and returned by `GET /api/v1/agents`:

```json
{
  "agent_id": "task:1f0c...:direct",
  "role": "recipe",
  "label": "Open application browser",
  "status": "waiting",
  "since": "2026-11-21T15:20:04Z",
  "owner_run_id": "1f0c...",
  "last_activity": "Allow open_application (reversible_write) targeting app:browser",
  "updated_at": "2026-11-21T15:20:04Z"
}
```

| Field | Meaning |
|---|---|
| `agent_id` | Stable for the agent's lifetime; key for upserts |
| `role` | See the table above |
| `label` | Short display name |
| `status` | `idle`, `running`, `waiting`, `done`, `error` |
| `since` | When the **current status** began. Elapsed time = now − `since` |
| `owner_run_id` | The run the agent works for. Every run agent belongs to exactly one run; a duty row points at its latest run, or `null` |
| `last_activity` | Short text (max 200 chars): what it is doing now, or how it ended |
| `updated_at` | Last change of status or activity |
| `duty` | Duty rows only (#59): `{duty_id, schedule, missed_run, next_run_at, last_run_at}` |

## Statuses

| Status | Meaning |
|---|---|
| `idle` | Known but not started. Planned tasks wait here until their `task:` dependencies finish |
| `running` | Actually executing (supervisor: the graph is running; worker: the worker pass is running) |
| `waiting` | Blocked on a human decision: a pending approval (confirm) or a clarify question. Nothing else is `waiting` |
| `paused` | The run is paused by a roster verb (#57); it resumes with `resume`. Emitted once the engine lands cooperative pause — part of the shared vocabulary already |
| `done` | Finished; see `last_activity` for how |
| `error` | A real failure: failed tool or receipt, policy denial, engine failure, or an unverifiable side effect (`unknown_outcome`) |

`agent.state` (the avatar) and `agent.updated` (the roster) are separate on
purpose: the avatar is one face, the roster lists the hands.

## Status mapping

### Supervisor (one per run)

| Run event | Status | `last_activity` |
|---|---|---|
| Run created (`POST /agent/runs`) | `running` | the user's request |
| Run pauses on `run.interrupt` (confirm or clarify) | `waiting` | the interrupt message |
| Run resumed | `running` | `user approved the action`, `user rejected the action`, or the clarify answer |
| Run completed | `done` | the spoken response |
| Run failed | `error` | the error message |
| Run cancelled | `done` | `cancelled` |

### Workers (discovery, knowledge, desktop, recipe)

All worker roles use the same mapping. It comes from the worker pass and its
C9 `AgentResult`, the same object that feeds `task.progress`:

| Fact | Status | `last_activity` |
|---|---|---|
| Packet created by `supervisor_plan` / `bounded_replan` | `idle` | `planned` |
| Worker pass starts (`TaskWorker.add_listener` "started") | `running` | the task objective |
| Result `completed` | `done` | result summary |
| Result `needs_input` (policy created an approval) | `waiting` | approval summary |
| Result `failed` | `error` | result summary |
| Result `blocked` (receipt `unknown_outcome`) | `error` | result summary |

When an approval is answered, the same task runs a new worker pass, so it
goes `waiting → running → done | error`.

Fast-route tasks skip planning, so they appear directly as `running`.
Today `discovery` and `knowledge` come from supervised plans, and direct
desktop actions use the `recipe` role; `desktop` follows the same mapping
once plans assign it.

### When the run ends

Worker agents that are still open cannot progress, so they are closed with a
reason instead of looking alive:

| Worker was | Run completed | Run failed | Run cancelled |
|---|---|---|---|
| `idle` | `done`, `not started: the run ended first` | same | same |
| `running` / `waiting` | `done` | `error` (run error message) | `done`, `cancelled` |

## Events and catch-up

- Every change publishes `agent.updated` to the run's session socket, with
  `run_id` = `owner_run_id`. An agent's first event is its creation. Duty rows
  belong to no session: their events go to every open socket.
- `GET /api/v1/agents?session_id={uuid}` returns `{"agents": [...]}` in
  creation order, duty rows included. Without `session_id` it returns all
  sessions. Use it on connect and after a reconnect; events are dropped while
  no socket is open.

## Limits and decisions

- **In memory.** The roster lives in the API process and keeps the agents of
  the runs `RunManager` keeps (last 200 finished runs). It is empty after a
  restart, except duty rows, which come back from their scheduler jobs;
  tasks, approvals and receipts stay durable in SQLite.
- **Only `/api/v1` runs.** Requests through the legacy `POST /agent/requests`
  route have no run and do not appear.
- **Cancelled is `done`.** The status set has no `cancelled`; a cancelled
  agent is `done` with `last_activity: "cancelled"`. Adding a status is a
  contract change for #55.
- **Deny is a clean failure.** Answering a confirm with `no` fails the task
  (`POLICY_DENIED "user rejected the action"`) and the row shows the reason
  in its `error` state; the engine never re-asks the same question (#58).
  An interrupt left unheard past its approval expiry follows the timeout
  policy (`auto_deny` by default, `escalate` re-issues first).
- **Verbs landed (#57).** `POST /api/v1/agents/{agent_id}/{verb}` maps a row
  onto its run: supervisors carry `pause` / `resume` / `cancel` / `retry`;
  task rows get `cancel` while `running` / `waiting`, `retry` on `error`, and
  `run_now` while `idle`. A task's cancel stops its own `retry` / `run_now`
  pass (the row ends `done` with `cancelled`), not its siblings or the run. A
  pause is cooperative - the current node, with any in-flight tool call,
  completes first - and a verb the engine cannot honestly perform is a typed
  `409`, never a silent no. See `docs/AI-Core/07-api-flow.md` "Roster verbs".
