// Engine-backed AgentRun: startRun + wait for run.response / interrupt on the session socket.
// Opt-in via VITE_NEXUS_ENGINE=1 until #41 owns full ui.command mapping.

import type { AppId } from '@/apps/registry'
import type { ServerEvent, UiCommandEvent, WmState } from '@/types/agentEvents'
import type { DesktopStore } from '@/wm/desktopStore'
import type { AgentRun, Reply } from './agentStore'
import { createEngineClient, type EngineClient, type EngineClientOptions } from './engineClient'
import { engineSessionId } from './engineSession'

const DEFAULT_TIMEOUT_MS = 60_000

export interface EngineAgentRunOptions {
  /** Pre-built client (must have been created with the same `onEvent` wiring, or omit and use fetch/socket injectors). */
  client?: EngineClient
  desktop?: DesktopStore
  timeoutMs?: number
  baseUrl?: string
  sessionId?: string
  WebSocketImpl?: EngineClientOptions['WebSocketImpl']
  fetchImpl?: EngineClientOptions['fetchImpl']
}

function wmStateFromDesktop(desktop: DesktopStore): WmState {
  const s = desktop.getState()
  const live = s.instances.filter((i) => !i.exiting)
  const focused = s.focusedId ? live.find((i) => i.id === s.focusedId) : undefined
  return {
    apps: live.map((i) => ({ app_id: i.appId, mode: i.mode })),
    focused_app_id: focused?.appId ?? null,
  }
}

function handleUiCommand(desktop: DesktopStore, cmd: UiCommandEvent['data']) {
  switch (cmd.action) {
    case 'open_app': {
      if (!cmd.app_id) return { ok: false as const, error: 'unknown app' }
      desktop.open(cmd.app_id as AppId)
      return { ok: true as const, wmState: wmStateFromDesktop(desktop) }
    }
    case 'close_app': {
      if (!cmd.app_id) return { ok: false as const, error: 'unknown app' }
      desktop.close(cmd.app_id as AppId)
      return { ok: true as const, wmState: wmStateFromDesktop(desktop) }
    }
    default:
      return { ok: false as const, error: `unsupported action: ${cmd.action}` }
  }
}

export function createEngineAgentRun(options: EngineAgentRunOptions = {}): AgentRun {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const desktop = options.desktop

  const pending = new Map<
    string,
    { resolve: (reply: Reply) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()

  let registeredRunId: string | null = null
  const onRunEvent = (event: ServerEvent) => {
    const runId = event.run_id
    if (!runId) return
    const entry = pending.get(runId)
    if (!entry) return

    if (event.type === 'run.response') {
      clearTimeout(entry.timer)
      pending.delete(runId)
      entry.resolve({ text: event.data.speech })
      return
    }
    if (event.type === 'run.interrupt') {
      clearTimeout(entry.timer)
      pending.delete(runId)
      entry.resolve({ text: event.data.message })
      return
    }
    if (event.type === 'run.error') {
      clearTimeout(entry.timer)
      pending.delete(runId)
      entry.reject(new Error(event.data.error.message))
      return
    }
    if (event.type === 'run.completed') {
      clearTimeout(entry.timer)
      pending.delete(runId)
      entry.resolve({ text: '' })
    }
  }

  const client =
    options.client ??
    createEngineClient({
      baseUrl: options.baseUrl,
      sessionId: options.sessionId ?? engineSessionId(),
      WebSocketImpl: options.WebSocketImpl,
      fetchImpl: options.fetchImpl,
      onEvent: onRunEvent,
      onUiCommand: desktop ? (cmd) => handleUiCommand(desktop, cmd) : undefined,
    })

  client.connect()

  const run: AgentRun = async (text, _agent, meta) => {
    const { run_id: runId } = await client.startRun(text, meta.source)
    registeredRunId = runId
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = pending.get(runId)
        if (!entry) return
        pending.delete(runId)
        entry.reject(new Error('run timed out'))
      }, timeoutMs)
      pending.set(runId, { resolve, reject, timer })
    })
  }
  ;(run as AgentRun & { __registered?: () => string | null }).__registered = () => registeredRunId
  return run
}