# 08 - Multi-step task runtime (issue #39)

How the plan-and-execute runtime composes with the supervisor and worker
graphs, and the queue semantics it exposes. This is the recorded decision for
issue #39 (Multi-step task runtime: planner / executor / task queue port).

## One orchestrator, not two

The main LangGraph (`agent/graphs/main_graph.py`) is the **only** orchestrator.
The task runtime is not a second runtime next to it — it *is* the graph's
dispatch loop plus the canonical `tasks` store:

```
supervisor_plan -> validate_plan -> dispatch_ready_tasks -> collect_merge
                        ^                                      |
                        |                              collect_merge
                        |                                      v
                        +-------------- bounded_replan <- evaluate_progress
                                                               |
                                                  synthesize_outcome -> END
```

- The **supervisor** (`agent/agents/supervisor.py`) decomposes a goal into
  bounded C3 packets with `task:` dependencies encoded in `input_refs`. It
  never executes anything.
- The **worker** (`agent/graphs/worker_graph.py`) is a bounded single pass per
  packet. Every pass, without exception, evaluates policy (step 7) and calls
  the trusted ExecutionGateway exactly once (step 10). Retries never re-enter
  the worker directly — they arrive as replanned packets.
- Automations or future features must schedule *through* this graph; they must
  not introduce competing background orchestrators or bespoke execution loops
  (see `docs/automations/migration.md` and the standing note in
  `docs/ISSUES.md` §7).

## Task queue semantics

The queue is the persistent `tasks` table (`modules/storage/schema.sql`) read
through the graph's `validate_plan` / `dispatch_ready_tasks` /
`evaluate_progress` loop.

| Property | Mechanism |
|---|---|
| **Status** | Canonical task status on every row: `created` / `planned` / `running` / `executed` / `succeeded` / `completed` / `failed` / `blocked` / `needs_input` / `unknown_outcome` / `cancelled`. `repos.tasks` is the query surface; the audit trail (`task_created`, `task_completed`, `task_replanned`) reconstructs any run. |
| **Priority** | `TaskPacket.priority` (C3, integer 1–9, default 5; persisted as `tasks.priority`). `dispatch_ready_tasks` drains the ready set highest-priority-first; equal priorities keep plan order (stable sort). Dependencies gate dispatch before priority applies — priority only orders work that is ready at the same time. |
| **Cancel** | Run-level cooperative cancel/pause via `RunGate` (`agent/graphs/run_gate.py`, issue #57): the graph checks the gate at every node boundary, so the in-flight step always completes and the checkpointer resumes exactly there. |

**Decision — cancel at run level, not per task.** A per-task cancel verb would
be a second control path racing the node-boundary model (a "cancelled" task
mid-batch would leave the graph's merged results half-authoritative). Cancels
target the request/thread (`request_id`); tasks of a cancelled run stop at the
next node boundary and their rows keep an honest status (`cancelled` at run
close, or their last verified state). Task-level suppression is expressed as
planning, not control: a replan simply omits the task.

## Error triage (RETRY / WAIT / ABORT / SKIP)

Ported as behavior (spec: Brahma `agent/error_handler.py` — port-as-spec, no
code copied; see the license note in `docs/ISSUES.md` §7). The graph triages
every worker result in `evaluate_progress`:

| Triage | Trigger | Behavior |
|---|---|---|
| **RETRY** | `failed`/`blocked` result, replan budget remaining (`NEXUS_MAX_REPLANS`, default 2) | `bounded_replan` re-plans only the unfinished branch; new packets get revision-scoped ids/keys (`...:r{revision}`) so replays stay safe; every replan is audited (`task_replanned`). |
| **WAIT** | `needs_input` (approval required) | The graph stops at the C5 checkpoint (`awaiting_approval`); the human decision resumes the exact approved packet through the same fingerprint. |
| **ABORT** | `unknown_outcome` receipt, or replan budget spent | `unknown_outcome` is never retried (the gateway owns it); with the budget spent the run converges to `synthesize_outcome`/`clarify` instead of looping. |
| **SKIP** | Policy-denied or invalid packet | Typed C9 failure (`POLICY_DENIED`/`INVALID_INPUT`); the packet never reaches the gateway and the run continues with the remaining work. |

## Run summary

`synthesize_outcome` merges worker summaries into a C9 `FinalResponse` with
evidence refs; a configured model may only *offer* the synthesis text
(`SynthesisOffer`, evidence refs must be a subset of collected evidence).
Every step of the run is reconstructable from `audit_events` per
`request_id`.

## Tests

- `tests/systems/test_task_runtime.py` — priority ordering of the ready set,
  priority persistence, and the system test: a 3-step plan whose middle step
  fails triages to exactly one bounded replan.
- `tests/systems/test_supervision.py` — dependency gating, parallel merge,
  replan bounds, evidence/provenance invariants.
- `tests/systems/test_gateway.py`, `test_policy.py` — the per-step trust
  boundary the worker cannot bypass.
