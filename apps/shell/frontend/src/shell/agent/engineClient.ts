// Client for the engine's /api/v1 surface: REST for runs, one WebSocket for events.
// The shell maintains the command socket for its desktop session.
//
//   const engine = createEngineClient({
//     onEvent: (e) => { if (e.type === 'agent.state') avatar.set(e.data.state) },
//     onUiCommand: (cmd) => ({ ok: true, wmState: desktop.snapshot() }),
//   })
//   engine.connect()
//   const { run_id } = await engine.startRun('open browser', 'voice')

import type {
  AgentCommandVerb,
  AgentIdentity,
  AgentPermissions,
  ApiError,
  CreateRunBody,
  EngineTool,
  RunSource,
  RunView,
  ServerEvent,
  UiCommandEvent,
  WmState,
  WsEnvelope,
} from '@/types/agentEvents'
import { engineBaseUrl } from '../engineConfig'

export interface UiCommandResult {
  ok: boolean
  error?: string
  wmState?: WmState
}

/** Effective engine settings from GET /api/v1/settings. Secrets are flags, never values. */
export interface EngineSettingsView {
  model_provider: string
  model_name: string
  model_base_url: string
  model_timeout_seconds: number
  has_model_api_key: boolean
  model_available: boolean
  artifact_root: string
  approved_roots: string[]
  auto_approve_reversible_write: boolean
  auto_approve_network_tools: boolean
  approval_ttl_seconds: number
  retrieval_mode: 'live' | 'fixtures' | null
  search_provider: string | null
  google_live_enabled: boolean | null
  has_retrieval_token: boolean
  notice?: string
}

/** A partial PUT /api/v1/settings body: omitted fields keep their value. */
export type EngineSettingsPatch = {
  model_provider?: string
  model_name?: string
  model_base_url?: string
  model_timeout_seconds?: number
  model_api_key?: string
  retrieval_mode?: 'live' | 'fixtures'
  search_provider?: 'duckduckgo-google' | 'google-duckduckgo' | 'google' | 'duckduckgo'
  google_live_enabled?: boolean
  retrieval_api_token?: string
  artifact_root?: string
  approved_roots?: string[]
  auto_approve_reversible_write?: boolean
  auto_approve_network_tools?: boolean
  approval_ttl_seconds?: number
}

export interface ProviderPreset {
  id: string
  label: string
  protocol: string
  kind: 'none' | 'local' | 'cloud'
  default_base_url: string
  default_model: string
  requires_api_key: boolean
  suggested_models: string[]
}

export interface EngineClientOptions {
  /** Default http://127.0.0.1:8000 (engine main.py). */
  baseUrl?: string
  /** One per desktop session; generated when omitted. */
  sessionId?: string
  onEvent?: (event: ServerEvent) => void
  /** Apply a ui.command; the client sends the ui.command.ack from the result. */
  onUiCommand?: (command: UiCommandEvent['data']) => UiCommandResult | Promise<UiCommandResult>
  onConnectionChange?: (connected: boolean) => void
  /** Listen only: send nothing on the socket (no ui.command.ack, no wm.state).
   *  For extra sockets such as the agents roster; the shell's own client answers commands. */
  observeOnly?: boolean
  /** For tests. */
  WebSocketImpl?: typeof WebSocket
  fetchImpl?: typeof fetch
}

export class EngineError extends Error {
  constructor(
    readonly status: number,
    readonly error: ApiError,
  ) {
    super(`${error.code}: ${error.message}`)
  }
}

const RECONNECT_MS = [500, 1000, 2000, 5000]

export function createEngineClient(options: EngineClientOptions = {}) {
  // engineBaseUrl() already trims; an explicit option is trimmed for symmetry.
  const baseUrl = (options.baseUrl ?? engineBaseUrl()).replace(/\/$/, '')
  const sessionId = options.sessionId ?? crypto.randomUUID()
  const WS = options.WebSocketImpl ?? WebSocket
  const doFetch = options.fetchImpl ?? fetch.bind(globalThis)

  let socket: WebSocket | null = null
  let closedByUs = false
  let attempt = 0
  let lastWmState: WmState | null = null

  const send = (type: string, data: unknown, runId: string | null = null) => {
    if (options.observeOnly || socket?.readyState !== WS.OPEN) return false
    const message: WsEnvelope<string, unknown> = { type, session_id: sessionId, run_id: runId, ts: new Date().toISOString(), data }
    socket.send(JSON.stringify(message))
    return true
  }

  const handleUiCommand = async (event: UiCommandEvent) => {
    let result: UiCommandResult
    try {
      result = options.onUiCommand ? await options.onUiCommand(event.data) : { ok: false, error: 'shell has no ui.command handler' }
    } catch (error) {
      result = { ok: false, error: String(error) }
    }
    send('ui.command.ack', { command_id: event.data.command_id, ok: result.ok, error: result.error, wm_state: result.wmState }, event.run_id)
  }

  const connect = () => {
    if (socket) return
    closedByUs = false
    const url = `${baseUrl.replace(/^http/, 'ws')}/api/v1/ws?session_id=${sessionId}`
    const ws = new WS(url)
    socket = ws
    ws.onopen = () => {
      if (socket !== ws) return
      attempt = 0
      options.onConnectionChange?.(true)
      if (lastWmState) send('wm.state', lastWmState)
    }
    ws.onmessage = (message) => {
      if (socket !== ws) return
      const event = JSON.parse(String(message.data)) as ServerEvent
      if (event.type === 'ui.command') void handleUiCommand(event)
      options.onEvent?.(event)
    }
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      options.onConnectionChange?.(false)
      if (closedByUs) return
      const delay = RECONNECT_MS[Math.min(attempt++, RECONNECT_MS.length - 1)]
      setTimeout(() => !closedByUs && connect(), delay)
    }
  }

  const close = () => {
    closedByUs = true
    socket?.close()
    socket = null
  }

  const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await doFetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const json = await response.json()
    if (!response.ok) throw new EngineError(response.status, json.error)
    return json as T
  }

  return {
    sessionId,
    connect,
    close,
    isConnected: () => socket?.readyState === WS.OPEN,

    /** Start a run. Progress arrives as events; the result is only the run id. */
    startRun: (text: string, source: RunSource = 'text', uiContext?: CreateRunBody['ui_context']) =>
      request<{ run_id: string; session_id: string; status: string }>('POST', '/agent/runs', {
        session_id: sessionId,
        text,
        source,
        ...(uiContext ? { ui_context: uiContext } : {}),
      }),

    /** Answer a run.interrupt: "yes"/"no" (or true/false) for confirm, text for clarify. */
    resume: (runId: string, answer: string | boolean) => request<RunView>('POST', `/agent/runs/${runId}/resume`, { resume: answer }),

    cancel: (runId: string) => request<RunView>('POST', `/agent/runs/${runId}/cancel`),

    getRun: (runId: string) => request<RunView>('GET', `/agent/runs/${runId}`),

    /**
     * Roster verbs (#57): the engine's per-agent command surface,
     * `POST /api/v1/agents/{agent_id}/{verb}` (pause | resume | cancel | retry | run_now).
     * Rejects with the shared error shape (409 CONFLICT) when the engine cannot
     * honestly perform the verb for that agent's current status. A verb that
     * policy gates returns `approval_required` with an `awaiting_input` run;
     * answer its interrupt through `resume`, as for a task approval.
     */
    agentCommand: (agentId: string, verb: AgentCommandVerb) =>
      request<{ agent_id: string; verb: AgentCommandVerb; run: RunView; approval_required?: boolean }>(
        'POST', `/agents/${encodeURIComponent(agentId)}/${verb}`,
      ),

    /** Agent roster for this session; live changes arrive as agent.updated. */
    listAgents: () =>
      request<{ agents: AgentIdentity[] }>('GET', `/agents?session_id=${sessionId}`).then((body) => body.agents),

    /** Registered tools with scope, current policy and last use (issue #30). */
    listTools: () => request<{ tools: EngineTool[] }>('GET', '/tools').then((body) => body.tools),

    /** Effective engine settings (the Settings app's AI Engine / Retrieval sections). */
    getSettings: () => request<{ settings: EngineSettingsView }>('GET', '/settings').then((body) => body.settings),

    /** Apply + persist settings changes; rejects with EngineError on a refused change. */
    putSettings: (patch: EngineSettingsPatch) =>
      request<{ settings: EngineSettingsView }>('PUT', '/settings', patch).then((body) => body.settings),

    /** OpenCode-style provider catalog + live model discovery. */
    listProviders: () =>
      request<{ providers: ProviderPreset[] }>('GET', '/providers').then((body) => body.providers),

    discoverModels: (provider?: string, baseUrl?: string) => {
      const params = new URLSearchParams()
      if (provider) params.set('provider', provider)
      if (baseUrl) params.set('base_url', baseUrl)
      const q = params.toString()
      return request<{ provider: string; models: string[] }>('GET', `/providers/models${q ? `?${q}` : ''}`).then(
        (body) => body.models,
      )
    },

    /** Require approval for a tool, or clear that override. Tighten-only: clearing
     *  never loosens a tool whose policy already requires approval. */
    setToolApproval: (toolId: string, requireApproval: boolean) =>
      request<{ tool: EngineTool }>('PATCH', `/tools/${encodeURIComponent(toolId)}`, {
        require_approval: requireApproval,
      }).then((body) => body.tool),

    /** Per-agent tool narrowing (#61), keyed by agent role. */
    listAgentPolicies: () =>
      request<{ policies: Record<string, AgentPermissions> }>('GET', '/agent-policies')
        .then((body) => body.policies),

    putAgentPolicy: (agentRole: string, policy: AgentPermissions) =>
      request<{ policy: AgentPermissions }>(
        'PUT', `/agent-policies/${encodeURIComponent(agentRole)}`, policy,
      ).then((body) => body.policy),

    /** Call on every layout change; re-sent automatically after a reconnect. */
    pushWmState: (state: WmState) => {
      lastWmState = state
      return send('wm.state', state)
    },
  }
}

export type EngineClient = ReturnType<typeof createEngineClient>
