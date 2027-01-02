// Wire contract for the engine's /api/v1 surface (docs/AI-Core/07-api-flow.md).
// Mirrors apps/engine/backend/api/events.py - change both together.

/** What the avatar should show. `acting` and `waiting` can render as `thinking` until they get art. */
export type AgentStateName = 'idle' | 'listening' | 'thinking' | 'acting' | 'waiting' | 'speaking' | 'error'

/** `schedule`: a scheduled duty came due (#59). */
export type RunSource = 'voice' | 'text' | 'ui' | 'schedule'

/** API-level run status. */
export type RunStatus = 'received' | 'running' | 'awaiting_input' | 'paused' | 'completed' | 'failed' | 'cancelled'

export type InterruptKind = 'confirm' | 'clarify'

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'skipped'

export type RunOutcome = 'ok' | 'failed' | 'cancelled'

/** Roster status of one engine agent (not the avatar - see AgentStateName). */
export type AgentStatus = 'idle' | 'running' | 'waiting' | 'paused' | 'done' | 'error'

/** Per-agent command verbs (#57): the engine's per-agent control surface. `open` is not a command - it routes the row into `InterruptPanel` (#58). */
export type AgentCommandVerb = 'pause' | 'resume' | 'cancel' | 'retry' | 'run_now'

/** When a duty is due (#59): `daily` at local `HH:MM`, or `once` at an ISO time. */
export interface DutySchedule {
  kind: 'daily' | 'once'
  at: string
}

/** A slot that passed while the engine was off: run it once at boot, or skip it. */
export type MissedRunPolicy = 'run_on_boot' | 'skip'

/** What a duty row adds to its identity (#59). Design: docs/automations/duties-and-actions.md. */
export interface DutyInfo {
  duty_id: string
  schedule: DutySchedule
  missed_run: MissedRunPolicy
  /** Next slot (ISO 8601, UTC); null when nothing is left to run. */
  next_run_at: string | null
  last_run_at: string | null
}

/** Per-agent tool narrowing (#61), read-only in the roster. */
export interface AgentPermissions {
  denied_tools: string[]
  denied_capability_groups: string[]
  denied_arguments: Array<{
    tool_id?: string
    field: string
    equals?: string
    prefix?: string
    contains?: string
  }>
}

/** One agent role's tool narrowing, edited in the Tools manager (#61). */
export interface AgentPolicy extends AgentPermissions {
  agent_role: string
}

/** A file the agent produced (#60), as a path the engine actually wrote. */
export interface AgentArtifact {
  artifact_id: string
  path: string
  title: string
  media_type?: string
}

/** One engine agent: `supervisor` per run, one worker per task, or one
 *  scheduled duty (#59). Contract: docs/agents-manager/agent-identity.md. */
export interface AgentIdentity {
  /** `supervisor:<run_id>`, the task id, or `duty:<duty_id>`. Stable for the agent's lifetime. */
  agent_id: string
  /** supervisor | discovery | knowledge | desktop | recipe | duty */
  role: string
  label: string
  status: AgentStatus
  /** When the current status began (ISO 8601). */
  since: string
  /** The run the agent works for; a duty's latest run, null before its first. */
  owner_run_id: string | null
  /** Short text: what it is doing now, or how it ended. */
  last_activity: string
  updated_at: string
  /** Duty rows only. */
  duty?: DutyInfo
  /** Read-only per-agent tool narrowing (#61). */
  permissions?: AgentPermissions
  /** Artifacts the agent produced (#60). */
  artifacts?: AgentArtifact[]
}

/** What a tool can touch (Tools manager, issue #30). */
export type ToolScope = 'read' | 'mutate' | 'network'
/** How policy gates a tool right now (engine `DecisionOutcome`). */
export type ToolPolicy = 'auto_approve' | 'approval_required' | 'denied'
export type ToolRisk = 'read_only' | 'reversible_write' | 'sensitive' | 'destructive'

/** One registered agent tool. Mirrors `tool_view` in
 *  apps/engine/backend/api/tools.py; change both together. */
export interface EngineTool {
  tool_id: string
  version: string
  capability_group: string
  description: string
  risk: ToolRisk
  side_effect: boolean
  native: boolean
  /** `enabled` unless the registry switched the tool off. */
  availability: string
  /** Pydantic JSON Schema of the tool's arguments. */
  input_schema?: unknown
  scope: ToolScope
  policy: ToolPolicy
  /** The user turned on "require approval" (tighten-only override). */
  require_approval: boolean
  /** Policy already requires approval (or denies): the toggle cannot change it. */
  policy_locked: boolean
  /** Last gateway execution start (ISO 8601), or null if never run. */
  last_used_at: string | null
}

export type UiAction =
  | 'open_app'
  | 'tidy'
  | 'fullscreen'
  | 'close_app'
  | 'focus'
  | 'move'
  | 'resize'
  | 'minimize'
  | 'maximize'
  | 'restore'
  | 'snap'
  | 'set_avatar_position'

/** Wire spelling. The shell's anchors.ts uses hyphens (top-left); convert at the edge. */
export type AvatarPosition =
  | 'top_left'
  | 'top_center'
  | 'top_right'
  | 'center'
  | 'bottom_left'
  | 'bottom_center'
  | 'bottom_right'

export interface ApiError {
  code: string
  message: string
  details: Record<string, unknown>
}

/** Every WebSocket message, both directions. */
export interface WsEnvelope<T extends string = string, D = Record<string, unknown>> {
  type: T
  session_id: string
  run_id: string | null
  ts: string
  data: D
}

// --- server -> client -------------------------------------------------------

export type AgentStateEvent = WsEnvelope<'agent.state', { state: AgentStateName }>
export type TaskProgressEvent = WsEnvelope<'task.progress', { task_id: string; tool_id: string | null; status: TaskStatus }>
export type UiCommandEvent = WsEnvelope<'ui.command', {
  command_id: string
  action: UiAction
  app_id: string | null
  data: Record<string, unknown>
}>
export interface Interrupt {
  kind: InterruptKind
  message: string
  options: string[]
}
/**
 * Typed widget payloads (plan §6.3): what the engine's tools produce and the shell
 * renders through the media/content kit as info widgets. Mirrors
 * `apps/engine/backend/schemas/widgets.py` — change both together. Both sides are
 * tested against `modules/ipc/fixtures/widgets.json`.
 */
export type ArticleBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: string[] }

export type WeatherWidgetPayload = {
  kind: 'weather'
  location: string
  temperature: string
  feels_like?: string
  condition: string
  humidity: string
  wind?: string
  units?: string
  source?: string
}

export type BriefingWidgetPayload = {
  kind: 'briefing'
  generated_at: string
  location: string
  weather: {
    available: boolean
    location?: string
    temperature?: string
    feels_like?: string
    condition?: string
    humidity?: string
    wind?: string
    units?: string
    source?: string
    error?: string
    note?: string
  }
  calendar: {
    available: boolean
    events: Array<{ title: string; detail?: string }>
    note?: string
  }
  mail: {
    available: boolean
    unread_count: number
    messages: Array<{ subject: string; sender?: string }>
    note?: string
  }
  summary: string
  spoken_narrative: string
  sources: string[]
}

export type WidgetPayload =
  | { kind: 'image'; src: string; alt: string; source?: string }
  | { kind: 'video'; src: string; embedUrl?: string; title?: string; poster?: string; source?: string }
  | { kind: 'article'; title: string; blocks: ArticleBlock[]; evidenceRefs: string[] }
  | {
      kind: 'search'
      cursor?: string | null
      notice?: string
      query: string
      results: Array<{ title: string; url: string; snippet: string; source: string }>
    }
  | WeatherWidgetPayload
  | BriefingWidgetPayload

/** Legacy loose form kept until the engine emits typed payloads only. */
export type Widget = Record<string, unknown>
export interface RunResponse {
  speech: string
  widgets: Array<WidgetPayload | Widget>
}
export type RunInterruptEvent = WsEnvelope<'run.interrupt', Interrupt>
export type RunResponseEvent = WsEnvelope<'run.response', RunResponse>
export type RunCompletedEvent = WsEnvelope<'run.completed', { status: RunOutcome }>
export type RunErrorEvent = WsEnvelope<'run.error', { error: ApiError }>
/** Full identity on every change; upsert by agent_id. */
export type AgentUpdatedEvent = WsEnvelope<'agent.updated', AgentIdentity>

export type ServerEvent =
  | AgentStateEvent
  | TaskProgressEvent
  | UiCommandEvent
  | RunInterruptEvent
  | RunResponseEvent
  | RunCompletedEvent
  | RunErrorEvent
  | AgentUpdatedEvent

// --- client -> server -------------------------------------------------------

export interface WmState {
  apps: Array<{ app_id: string; mode?: string; [key: string]: unknown }>
  focused_app_id: string | null
}

export type UiCommandAck = WsEnvelope<'ui.command.ack', { command_id: string; ok: boolean; error?: string; wm_state?: WmState }>
export type WmStateMessage = WsEnvelope<'wm.state', WmState>

// --- REST -------------------------------------------------------------------

export interface CreateRunBody {
  session_id: string
  text: string
  source?: RunSource
  ui_context?: { active_surface?: string; selected_refs?: string[] }
}

export interface RunView {
  run_id: string
  session_id: string
  source: RunSource
  status: RunStatus
  agent_state: AgentStateName
  route: string | null
  request_ids: string[]
  response: RunResponse | null
  interrupt: Interrupt | null
  errors: unknown[]
  created_at: string
  updated_at: string
}
