# 07 - API flow (shell ⇄ engine)

> **Status key:** endpoints, event names and payloads below are **Implemented** in `apps/engine/backend/api/` and covered by `tests/systems/test_api_flow.py`. Items marked **Open decision** still need a team call.
>
> **Source of truth:** the team diagram `agent-langgraph.excalidraw` ("API FLOW" section). Payloads and enum values here follow it exactly; where the engine differs underneath, that is listed in "Known limits".

This page is the contract between the React shell (and voice) and the Python engine. It sits *in front of* the main graph from [03 - How it works](03-how-it-works.md); it does not change routing, policy, or the gateway. It adds three things:

1. **Runs.** A run is one user interaction. It may span several engine requests (C1) when the graph pauses for a human and continues.
2. **One WebSocket per session** that narrates the run as it happens. The avatar listens to `agent.state`, and the shell shows interrupts and replies from the other events.
3. **`ui.command` / `ui.command.ack`.** This is how an *approved* native tool call reaches the shell. It plugs into the existing `DesktopBridge` seam, so the gateway stays the only authority path.

```
shell ──REST──▶ /api/v1/agent/runs ─────▶ RunManager ─▶ CoreEngine (main graph)
shell ◀══WS═══ /api/v1/ws ◀── SessionHub ◀── run events, ui.command (from gateway)
shell ══WS═══▶ ui.command.ack, wm.state
```

## Naming rules

- REST: `/api/v1` prefix, plural nouns, `snake_case` JSON fields (`session_id`, never `sessionId`).
- WebSocket event types: lowercase `dot.case` (`agent.state`, `ui.command.ack`).
- IDs: `session_id` (UUID, one per desktop session), `run_id`, `request_id`, `task_id`, `command_id`, `approval_id`, `app_id`.
- Errors everywhere: `{"error": {"code": "...", "message": "...", "details": {}}}`. Codes are the C-contract `ErrorCode` values plus `NOT_FOUND`, `CONFLICT`, `ENGINE_FAILURE` at the API layer.
- Avatar positions on the wire: `top_left`, `top_center`, `top_right`, `center`, `bottom_left`, `bottom_center`, `bottom_right`. The shell's `anchors.ts` uses hyphens (`top-left`), so convert at the edge.
- Source of truth: Python `api/events.py`, mirrored in TypeScript `apps/shell/frontend/src/types/agentEvents.ts`. Change both in one PR.

## REST endpoints

| Method | Path | Body | Returns |
|---|---|---|---|
| `POST` | `/api/v1/agent/runs` | `{session_id, text, source: "voice"\|"text"\|"ui", ui_context?}` | `202 {run_id, session_id, status: "received"}` |
| `GET` | `/api/v1/agent/runs/{run_id}` | – | Run view (status, agent_state, route, request_ids, response, interrupt, errors) |
| `POST` | `/api/v1/agent/runs/{run_id}/resume` | `{resume: "yes"\|"no"\|true\|false}` for confirm, `{resume: "<text>"}` for clarify | `202` run view, `409` if nothing is pending |
| `POST` | `/api/v1/agent/runs/{run_id}/cancel` | – | Run view with `status: "cancelled"`; a pending approval is rejected |
| `GET` | `/api/v1/agents?session_id={uuid}` | – | `{agents: [AgentIdentity]}` roster; `session_id` optional (all sessions when omitted), `400` if not a UUID. See [agent identity](../agents-manager/agent-identity.md) |
| `POST` | `/api/v1/agents/{agent_id}/pause` | – | `202 {verb, agent_id, run}` — roster verbs (#57). `409 CONFLICT` when the engine cannot honestly perform the verb for that agent, `404` when it is not on the roster. See [verbs](#roster-verbs) |
| `POST` | `/api/v1/agents/{agent_id}/resume` | – | Continue a **paused** run from its checkpoint (not the interrupt answer) |
| `POST` | `/api/v1/agents/{agent_id}/cancel` | – | Stop the agent's run, without asking: the in-flight call completes first, then the run closes |
| `POST` | `/api/v1/agents/{agent_id}/retry` | – | A failed run restarts as a new run of the same request; a failed task re-runs a new attempt |
| `POST` | `/api/v1/agents/{agent_id}/run_now` | – | Start planned (idle) work now, when its own dependencies are satisfied; on a duty row, start the duty's request as a new run |
| `GET` | `/api/v1/duties` | – | `{duties: [Duty]}`: scheduled duties (#59). See [duties and actions](../automations/duties-and-actions.md) |
| `POST` | `/api/v1/duties` | `{label, request, schedule: {kind: "daily"\|"once", at}, missed_run?: "run_on_boot"\|"skip"}` | `201 {duty}`; the duty appears as an idle roster row in every session |
| `PATCH` | `/api/v1/duties/{duty_id}` | `{schedule?, missed_run?}` | `{duty}`, `404` when unknown |
| `DELETE` | `/api/v1/duties/{duty_id}` | – | `{duty}`; its row closes as `done` (`duty removed`), `404` when unknown |
| `GET` | `/api/v1/tools` | – | `{tools: [...]}`: registered tool contracts incl. `input_schema` (JSON Schema), plus `scope` (`read`\|`mutate`\|`network`), `policy` (`auto_approve`\|`approval_required`\|`denied`, the static outcome with user overrides applied), `require_approval` (user override), `policy_locked` (approval already required without the override) and `last_used_at` (latest `tool_executions.started_at`, or `null`) |
| `PATCH` | `/api/v1/tools/{tool_id}` | `{require_approval: bool}` | `{tool}` view as above. **Tighten-only:** `true` stores an override in `tool_policy_overrides` that the policy and the gateway's read-only bypass both honour; `false` clears it but never loosens a locked tool. Appends audit `tool_policy_changed`. 404 `TOOL_UNAVAILABLE`, 400 for other fields |
| `GET` | `/api/v1/health` | – | `{status, service, api_version, model_provider}` |
| `GET` | `/api/v1/providers` | – | `{providers: [...]}`: OpenCode-style provider catalog (id, label, protocol, kind, default_base_url, default_model, requires_api_key, suggested_models) |
| `GET` | `/api/v1/providers/models` | `?provider=&base_url=` | `{provider, models: [...]}`: live model discovery for a provider (falls back to suggested models when unreachable) |
| `PUT` | `/api/v1/workspaces/{workspace_id}` | `{name?, layout}` | `persist_workspace`: upsert the shell's layout envelope `{version, savedAt, session}` into SQLite `workspaces.layout` → `{saved, workspace_id, saved_at}` (400 bad id/envelope, 413 over 256 KiB) |
| `GET` | `/api/v1/workspaces/{workspace_id}` | – | Restore on launch: `{workspace_id, name, layout, created_at}`, 404 when nothing is saved |
| `WS` | `/api/v1/ws?session_id={uuid}` | – | Event stream (below). Closes with 1008 for a non-UUID session. |

`ui_context` is optional. When omitted, `ui_context.active_surface` is filled from the session's latest `wm.state.focused_app_id`.

The legacy routes (`/health`, `/agent/requests`, `/agent/approvals/{id}/decision`) are unchanged. `/desktop/state` and `/agent/invoke` were removed with the old ReAct loop (issue #40); use `/api/v1/agent/runs` and the `wm.state` event instead.

## WebSocket envelope

Every message, in both directions:

```json
{
  "type": "ui.command",
  "session_id": "3556bf30-6e8e-4381-b1c0-94d7587ad1c2",
  "run_id": "113091db-a7ca-4603-9c64-04a745405e7a",
  "ts": "2026-11-04T19:00:00Z",
  "data": { "command_id": "cmd_c556b4f67440", "action": "open_app", "app_id": "browser" }
}
```

Events only go to sockets of the same `session_id`. If no socket is open, events are dropped, and `GET /agent/runs/{run_id}` is the catch-up path.

### Server → shell

| type | data | When |
|---|---|---|
| `agent.state` | `{state}` | Avatar state changes (deduplicated) |
| `task.progress` | `{task_id, tool_id, status}` | A task finished. `tool_id` is `null` for a task that called no tool. |
| `ui.command` | `{command_id, action, app_id, data}` | An approved native tool needs the shell. **Must be acked.** |
| `run.interrupt` | `{kind: "confirm"\|"clarify", message, options}` | The run is paused for the user |
| `run.response` | `{speech, widgets[]}` | Final answer (speak it, show it). `widgets` holds typed payloads (`schemas/widgets.py`) built from observed tool outputs by `api/widgets.py`: searches, fetched pages, created documents, weather reports and daily briefings; search results can also be inferred into a video / image / article widget (`infer_media_widget`). The shell validates and places them with `showRunWidgets`. |
| `run.completed` | `{status: "ok"\|"failed"\|"cancelled"}` | Always the last event of a run. Details: `GET /agent/runs/{run_id}`. |
| `run.error` | `{error: {code, message, details}}` | Run failed, or *this socket* sent a bad message |
| `agent.updated` | `{agent_id, role, label, status, since, owner_run_id, last_activity, updated_at}` | An agent appeared or its status/activity changed. Full identity every time; upsert by `agent_id`. Not the avatar (`agent.state`) |

### Shell → server

| type | data | When |
|---|---|---|
| `ui.command.ack` | `{command_id, ok, error?, wm_state?}` | After applying (or refusing) a `ui.command` |
| `wm.state` | `{apps: [{app_id, mode?, …}], focused_app_id}` | On every layout change, and again after reconnect |

### Fixed values

| Name | Values |
|---|---|
| `agent.state` | `idle`, `listening`, `thinking`, `acting`, `waiting`, `speaking`, `error` |
| `source` | `voice`, `text`, `ui`, `schedule` (a duty came due, #59) |
| interrupt `kind` | `confirm`, `clarify` |
| task `status` | `queued`, `running`, `done`, `failed`, `skipped` (only `done`/`failed`/`skipped` are emitted today) |
| `run.completed` `status` | `ok`, `failed`, `cancelled` |
| `agent.updated` `status` | `idle`, `running`, `waiting`, `paused`, `done`, `error` |
| `ui.command` `action` | `open_app`, `close_app`, `focus`, `move`, `resize`, `minimize`, `maximize`, `restore`, `snap`, `set_avatar_position` |
| avatar position | `top_left`, `top_center`, `top_right`, `center`, `bottom_left`, `bottom_center`, `bottom_right` |

REST run `status` (`GET /agent/runs/{run_id}`) is `received`, `running`, `awaiting_input`, `paused`, `completed`, `failed`, `cancelled`. It is API-level; the engine's request statuses (doc 02 vocabulary) are unchanged underneath, and a run's `request_ids` point at them. C9 task results map to task `status` as `completed` → `done`, `failed` → `failed`, `blocked` → `skipped`.

## Roster verbs

`POST /api/v1/agents/{agent_id}/{verb}` (#57) maps a roster row onto its run's controls. The verbs are honest about what the engine can perform, and a verb that does not fit the row's status is a typed `409 CONFLICT`, never a silent no:

| Verb | Who | When it works | What happens |
|---|---|---|---|
| `pause` | supervisor | run `running` | Cooperative: the current node — including an in-flight tool call — **completes first**, then the run halts at a node boundary (`paused`). No half-applied mutations |
| `resume` | supervisor | run `paused` | The run continues from its checkpoint |
| `cancel` | supervisor / task | run / a running or waiting task | On a supervisor, the same cooperative stop: the in-flight call completes first, then the run closes. On a task, only its own `retry` / `run_now` pass stops (hard); work dispatched by the main graph has no per-task node boundary and answers `409` — use the run's cancel. A started call without a receipt reconciles as `unknown_outcome`. Stopping work that already needed approval asks for it again through `run.interrupt` |
| `retry` | supervisor / task | failed run / errored task | The run restarts as a new run of the same request; the task re-runs a fresh bounded pass (attempt + 1) while its run is paused |
| `run_now` | task | `idle`, deps satisfied, run paused | The planned task starts now; if its pass needs a human, the paused run takes the interrupt, so the ask stays answerable |
| `run_now` | duty | `idle` or `error`, its last run finished | The duty's request starts as a new run (#59); `409` while its last run is still going. Duty rows have no other verb |

Worker passes cannot be paused or resumed individually (they run inside the graph's nodes) — those verbs are supervisor-only and refused with `409` on a task row. A task's `cancel` stops only the bounded pass a `retry` / `run_now` started; the run and its other tasks keep going.

Every verb passes a deterministic policy gate (#57). Controls that cannot apply a new mutation are auto-approved. Stopping a mutating task that is already in flight is gated: the command returns `202 {verb, agent_id, run, approval_required: true}` with the run in `awaiting_input`, raises a normal `run.interrupt`, and applies the verb only when that approval is answered with `POST /agent/runs/{run_id}/resume`. A denial leaves the work running; the run's existing timeout policy (#58) closes an unanswered ask.

### Interrupt denial and timeouts (#58)

Answering a confirm with `no` (`POST /agent/runs/{run_id}/resume`) is a **clean failure**: the task fails with `POLICY_DENIED "user rejected the action"`, the roster row shows the reason in its `error` state, and the same question is never asked twice. An interrupt left unheard past its approval expiry is handled by policy (`NEXUS_INTERRUPT_TIMEOUT_POLICY`):

- `auto_deny` (default) — the run fails cleanly with `APPROVAL_EXPIRED`; rows show the timeout reason.
- `escalate` — the ask is re-issued with a fresh expiry (up to `NEXUS_INTERRUPT_MAX_ESCALATIONS`, default 2), the avatar shows `error` while it waits, then the run is denied.

## Avatar mapping

`agent.state` is derived from main-graph nodes (`NODE_AGENT_STATE` in `api/events.py`):

| Graph moment | `agent.state` |
|---|---|
| mic open (shell-side, no event) | `listening` |
| `ingest_build_context` (diagram: ingest) | `listening` |
| `choose_route`, `clarify`, `supervisor_plan`, `validate_plan`, `bounded_replan`, `synthesize_outcome` (route / plan) | `thinking` |
| `fast_direct_task`, `dispatch_ready_tasks`, approved resume (execute_tool) | `acting` |
| `run.interrupt` pending (confirm / clarify) | `waiting` |
| after `run.response` (respond) | `speaking` → `idle`, then `run.completed` |
| run failed | `error` |
| run cancelled (END) | `idle` |

The shell's avatar art currently has `idle/listening/thinking/speaking/error`. Until new frames exist, render `acting` and `waiting` as `thinking`.

## Sequence: "open browser" spoken, confirmed, applied

```mermaid
sequenceDiagram
  participant Mic as Browser STT
  participant UI as Shell (UI + avatar)
  participant API as /api/v1
  participant G as Main graph + gateway
  UI->>API: WS connect /api/v1/ws?session_id=S
  Mic->>UI: transcript "open browser"
  UI->>API: POST /agent/runs {session_id:S, text, source:"voice"}
  API-->>UI: 202 {run_id:R}
  API->>G: handle_request (streamed)
  API-->>UI: agent.state listening → thinking → acting
  G-->>API: needs approval (reversible_write)
  API-->>UI: agent.state waiting · run.interrupt {kind:"confirm", approval_id}
  UI->>API: POST /agent/runs/R/resume {resume:"yes"}
  API->>G: resume_after_decision(approved)
  G->>API: gateway → UiCommandBridge
  API-->>UI: ui.command {command_id, action:"open_app", app_id:"browser", data:{}}
  UI->>API: ui.command.ack {command_id, ok:true, wm_state}
  API-->>UI: run.response {speech, widgets} · agent.state speaking → idle · run.completed {status:"ok"}
```

## `ui.command` and receipts

`api/ui_bridge.py` implements the existing `DesktopBridge` interface (`invoke_native_command`). The gateway calls it exactly as before, and the outcome maps onto the existing receipt rules:

| What happens | Receipt (C7) |
|---|---|
| No open socket for the session, or the tool has no UI mapping | `failed`, `TOOL_UNAVAILABLE` (provably not started; same as before this layer) |
| Shell acks `ok: true` | `succeeded`; observation includes `transport: "ws"`, `command_id`, `wm_state` |
| Shell acks `ok: false` | `failed`, `ADAPTER_FAILURE` |
| No ack within `NEXUS_UI_ACK_TIMEOUT_MS` (default 2000) | `unknown_outcome`: the shell may have applied it, so it is never re-run blindly |

The shell must therefore ack **every** `ui.command`, including refusals. `engineClient.ts` does this automatically.

### Making another tool UI-backed

1. Register it in `agent/tools/registry.py` with a `native_command_id` (risk, targets and idempotency as usual).
2. Add one line to `NATIVE_TO_UI` in `api/ui_bridge.py` that maps the tool args to `(UiAction, app_id, data)`.
3. Handle that `action` in the shell's `onUiCommand` handler.
4. Add a test next to `test_confirm_then_ui_command_round_trip`.

## Running the connected shell

From the repository root, activate the backend Python environment and install the
locked npm dependencies. Run these commands in the same terminal so both
processes inherit the retrieval token:

```sh
(
  export NEXUS_API_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
  python apps/engine/backend/launcher.py --port 8000 &
  engine_pid=$!
  trap 'kill "$engine_pid" 2>/dev/null || true' EXIT
  npm --prefix apps/shell/frontend run dev -- --host 127.0.0.1 --port 1420 --strictPort
)
```

Open the shell at `http://127.0.0.1:1420`. **Engine online** means the session
WebSocket is connected. Spotlight sends typed requests and final **Speak request**
transcripts to the runs API. Speech input requires a browser with Web Speech
recognition and microphone permission. Engine events update the avatar and
display approval or clarification prompts. A disconnected shell supports local
layout commands and reconnects automatically.

Try **fullscreen browser**, **close browser**, **open browser**, and **tidy desktop**.
The gateway requests approval according to policy, and the shell acknowledges
each grid action with the resulting desktop state. Try **search for boiled eggs**
and click a result to read it. The first agent page is delivered in
`run.response.widgets`. Pagination and article reads share Browser's retrieval
transport. Set `NEXUS_GOOGLE_SEARCH_ENABLED=0` to use DuckDuckGo alone, or
`NEXUS_RETRIEVAL_MODE=fixtures` for a reproducible offline engine run.

## Voice

**Decided** in [`docs/voice/decision.md`](../voice/decision.md) (issue #34): option (a). Speech recognition is the shell's Web Speech API (`SpeechRecognition`). Speech output goes through the engine (Piper or edge-tts, chosen in #36). Implementation plan: [`docs/voice/plan.md`](../voice/plan.md).

```
mic button / push-to-talk ─▶ SpeechInput (wraps SpeechRecognition)      agent.state: listening
  └─▶ transcript preview (Enter submits, Esc cancels)
        └─▶ POST /api/v1/agent/runs {text, source:"voice"}   (unchanged)   agent.state: thinking …
              └─▶ run.response.speech ─▶ SpeechSink.speak(text)
                    ├─▶ POST /api/v1/voice/tts {text, voice?} ─▶ audio/wav ─▶ playback   agent.state: speaking until playback ends
                    └─▶ muted / endpoint down: silent, the reply bubble only (the run is unaffected)
listening starts while speaking ─▶ SpeechSink.stop() (barge-in)
```

| Method | Path | Body | Returns | Status |
|---|---|---|---|---|
| `POST` | `/api/v1/voice/tts` | `{text, voice?}` | `audio/wav` (Piper / fixture) or `audio/mpeg` (edge-tts) | Implemented (#36) |

**TTS env vars:** `NEXUS_TTS_PROVIDER` (`piper` default, `edge`, `none`, `fixture`), `NEXUS_PIPER_MODEL`, `NEXUS_PIPER_DATA_DIR`, `NEXUS_PIPER_BINARY`, `NEXUS_EDGE_VOICE`, `NEXUS_TTS_TIMEOUT_MS`, `NEXUS_TTS_FIXTURE`. Errors: `INVALID_INPUT` 400, `TTS_UNAVAILABLE` 503, `TTS_TIMEOUT` 504. Optional install: `pip install -r requirements-voice.txt`.

**Shell playback (#36):** `src/shell/voice/speechSink.tsx`. Settings → “speak replies”. Mute / TTS failure → silent bubble; the run is unaffected. Replies arrive through the live engine session (`run.response.speech`) or the local keyword agent; both go through the same sink. Manual loop: [`docs/voice/loop-checklist.md`](../voice/loop-checklist.md).

**What leaves the machine.** Nexus sends only the final transcript to the engine; it never uploads audio. The recognizer is the webview's, though, and Chromium's streams mic audio to its vendor's speech service: Microsoft in WebView2/Edge, Google in Chrome. Voice input therefore needs network access and is not private to the device. The mic tooltip says so.

**STT error states** (each shown explicitly by the mic control; typed input always keeps working):

| State | Cause |
|---|---|
| `unsupported` | No `SpeechRecognition` in this webview, or `language-not-supported` |
| `permission-denied` | `not-allowed` / `service-not-allowed` (mic blocked) |
| `mic-unavailable` | `audio-capture`: no microphone, or it couldn't be opened |
| `service-unreachable` | `network`, a throwing `start()`, or no answer within 5 s of starting: the vendor speech service. Known on WebView2 Runtime 153 ([WebView2Feedback #5724](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5724)) |
| `engine-unreachable` | Transcript ready but `POST /agent/runs` failed; the transcript is kept for retry |

`no-speech` and `aborted` just return to idle.

**Shell side (implemented, #35):** `src/shell/voice/speechInput.ts` wraps the recognizer; `voice/voiceStore.tsx` holds the state; `chrome/MicButton.tsx` is the menu-bar control. Click toggles listening. Hold **Ctrl+Shift+Space** (⌘⇧Space on macOS) to talk, and release to finish. **Esc** cancels listening, the preview, or an error. The preview is Spotlight prefilled with the transcript, with "ask" leading; Enter sends it as `ask(text, 'voice')`. While the engine session is connected, `AgentRun` passes that source to `engineClient.startRun(text, source)`; otherwise the local keyword agent answers.

**Speech sink.** One shell `SpeechSink` speaks everything: run replies now, attention/proactive alerts later (M3). If `/voice/tts` fails or times out, or the user muted voice in Settings, it falls back to the silent reply bubble and never fails the run.

Latency and word error rate are measured by `scripts/voice-bench/` (`webspeech.html` + `bench.py --backend tts`). The full loop, including the engine run, is #37.

## Not in this layer (owned by other tracks)

| Item | Owner | Note |
|---|---|---|
| `GET/PUT /api/v1/workspaces/{id}` (layout restore/save) | Window manager | Live shell uses `wm/desktopStore.tsx` + `wm/workspacePersistence.ts` (`nexus-desktop-v1` cache + SQLite `workspaces.layout`) |
| `POST /api/v1/web/search`, `/web/browse` | Web search | Shared with the registered search_web and fetch_page gateway tools |
| `GET/POST /api/v1/files…` | Layout | |

## Known limits / open decisions

- **Open decision:** runs are kept in memory (the last 200 finished runs). Engine requests, tasks, approvals and receipts are already durable in SQLite. Persist runs only if the shell needs history across restarts.
- **Open decision:** a clarify answer is treated as the new full instruction ("open browser"), not as a fragment ("browser"). The shell should prefill the original text in the clarify bubble.
- Cancelling mid-execution can leave an execution started without a receipt. The gateway reports it as `unknown_outcome` on the next attempt, which is the intended reconcile path (doc 03 §7).
- **Not yet implemented (Agent-owned in the diagram):** `POST /api/v1/tools/{tool_id}/invoke`. `PATCH /api/v1/tools/{tool_id}` is implemented as tighten-only (issue #30); loosening a tool's policy needs design sign-off.
- **Engine differs from the diagram's MAIN GRAPH:** the engine's 12 nodes do not use `Send` fan-out, `interrupt()`/`Command(resume=…)`, or `thread_id = session_id`. Confirm goes through the C5 approval service, and a clarify answer starts a child request (`parent_request_id`). The wire contract above is the same either way.
- `session_id` must be a UUID (C1 contract), not a short id like the diagram's `s_8f2c` example.
- Tool ids are flat (`open_application`), not the diagram's `module.action` form.
- `run.response.speech` is the engine's synthesized summary. With `NEXUS_MODEL_PROVIDER=none` it is deterministic and terse, so a model provider or a response template should shape it before TTS.
