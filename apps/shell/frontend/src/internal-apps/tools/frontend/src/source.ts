import type { AgentPermissions, EngineTool } from '@/types/agentEvents'
import type { EngineClient } from '@/shell/agent/engineClient'
import { FIXTURE_TOOLS } from './fixtures'

// The Tools manager's data seam. Live: the engine's GET/PATCH /api/v1/tools via
// engineClient. Offline: a fixture mirroring the registry, with the user's
// toggles kept in localStorage. `withFallback` picks one per load and says
// which, so the widget never passes fixture data off as the engine's.

export type AgentPolicyView = AgentPermissions

export interface ToolsSource {
  list(): Promise<EngineTool[]>
  /** Tighten-only: `true` adds an approval requirement; `false` clears the
   *  user's override but never loosens a tool whose policy already asks. */
  setRequireApproval(toolId: string, requireApproval: boolean): Promise<EngineTool>
  /** Per-agent tool narrowing (#61). Optional so minimal test sources stay simple. */
  listAgentPolicies?(): Promise<Record<string, AgentPolicyView>>
  putAgentPolicy?(agentRole: string, policy: AgentPolicyView): Promise<AgentPolicyView>
}

export const AGENT_ROLES = ['discovery', 'knowledge', 'desktop', 'recipe', 'supervisor'] as const

export const EMPTY_AGENT_POLICY: AgentPolicyView = {
  denied_tools: [],
  denied_capability_groups: [],
  denied_arguments: [],
}

export type SourceMode = 'live' | 'offline'

export interface FallbackSource extends ToolsSource {
  /** Where the last successful list() came from; null before the first load. */
  readonly mode: SourceMode | null
}

// --- offline fixture ----------------------------------------------------------

export const STORAGE_KEY = 'nexus-tools'
export const AGENT_POLICIES_KEY = 'nexus-agent-policies'

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>
type Overrides = Record<string, boolean>

function defaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function loadOverrides(storage: Storage | null): Overrides {
  try {
    const raw = JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null')
    if (!raw || typeof raw.overrides !== 'object' || raw.overrides === null) return {}
    return Object.fromEntries(Object.entries(raw.overrides).filter(([, v]) => v === true)) as Overrides
  } catch {
    return {}
  }
}

function saveOverrides(storage: Storage | null, overrides: Overrides) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify({ version: 1, overrides }))
  } catch {
    /* keep in memory */
  }
}

function loadPolicies(storage: Storage | null): Record<string, AgentPolicyView> {
  try {
    const raw = JSON.parse(storage?.getItem(AGENT_POLICIES_KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return {}
    const result: Record<string, AgentPolicyView> = {}
    for (const [role, value] of Object.entries(raw)) {
      if (value && typeof value === 'object') {
        const p = value as Partial<AgentPolicyView>
        result[role] = {
          denied_tools: Array.isArray(p.denied_tools) ? p.denied_tools : [],
          denied_capability_groups: Array.isArray(p.denied_capability_groups) ? p.denied_capability_groups : [],
          denied_arguments: Array.isArray(p.denied_arguments) ? p.denied_arguments : [],
        }
      }
    }
    return result
  } catch {
    return {}
  }
}

function savePolicies(storage: Storage | null, policies: Record<string, AgentPolicyView>) {
  try {
    storage?.setItem(AGENT_POLICIES_KEY, JSON.stringify(policies))
  } catch {
    /* keep in memory */
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export interface FixtureOptions {
  storage?: Storage | null
  /** Artificial latency so loading states are real (default 240 ms). */
  delayMs?: number
  now?: () => number
}

/** The registry as the engine would report it, plus the user's local toggles.
 *  Applies the same tighten-only rule as the engine's Policy.static_outcome. */
export function createFixtureSource(options: FixtureOptions = {}): ToolsSource {
  const storage = options.storage === undefined ? defaultStorage() : options.storage
  const delay = options.delayMs ?? 240
  const now = options.now ?? Date.now
  let overrides = loadOverrides(storage)
  let policies = loadPolicies(storage)

  const view = (id: string): EngineTool => {
    const base = FIXTURE_TOOLS.find((t) => t.tool_id === id)
    if (!base) throw new Error(`tool ${id} is not registered`)
    const { usedMinutesAgo, ...rest } = base
    const requireApproval = overrides[id] === true
    const policy =
      rest.availability !== 'enabled' ? 'denied' : requireApproval ? 'approval_required' : rest.policy
    return {
      ...rest,
      policy,
      require_approval: requireApproval,
      last_used_at: usedMinutesAgo === null ? null : new Date(now() - usedMinutesAgo * 60_000).toISOString(),
    }
  }

  return {
    async list() {
      await wait(delay)
      return FIXTURE_TOOLS.map((t) => view(t.tool_id))
    },
    async setRequireApproval(toolId, requireApproval) {
      await wait(delay / 2)
      view(toolId) // throws for unknown tools, like the engine's 404
      const next = { ...overrides }
      if (requireApproval) next[toolId] = true
      else delete next[toolId]
      overrides = next
      saveOverrides(storage, overrides)
      return view(toolId)
    },
    async listAgentPolicies() {
      await wait(delay)
      return { ...policies }
    },
    async putAgentPolicy(agentRole, policy) {
      await wait(delay / 2)
      const saved: AgentPolicyView = {
        denied_tools: [...new Set(policy.denied_tools)].sort(),
        denied_capability_groups: [...new Set(policy.denied_capability_groups)].sort(),
        denied_arguments: policy.denied_arguments,
      }
      policies = { ...policies, [agentRole]: saved }
      savePolicies(storage, policies)
      return saved
    },
  }
}

// --- live engine --------------------------------------------------------------

export function engineSource(
  client: Pick<EngineClient, 'listTools' | 'setToolApproval'>
    & Partial<Pick<EngineClient, 'listAgentPolicies' | 'putAgentPolicy'>>,
): ToolsSource {
  return {
    list: () => client.listTools(),
    setRequireApproval: (toolId, requireApproval) => client.setToolApproval(toolId, requireApproval),
    ...(client.listAgentPolicies ? { listAgentPolicies: () => client.listAgentPolicies!() } : {}),
    ...(client.putAgentPolicy
      ? { putAgentPolicy: (agentRole: string, policy: AgentPolicyView) => client.putAgentPolicy!(agentRole, policy) }
      : {}),
  }
}

// --- live with offline fallback -------------------------------------------------

/** Same budget as wm/workspacePersistence.ts: a missing engine must not stall the widget. */
export const LOAD_TIMEOUT_MS = 1500

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`engine did not answer within ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** Try the engine on every load; fall back to the fixture when it is not
 *  reachable. Toggles go to whichever source served the last load, so an
 *  offline toggle never pretends to have reached the engine (and a failed
 *  live toggle surfaces as an error instead of being written locally). */
export function withFallback(
  primary: ToolsSource,
  fallback: ToolsSource,
  timeoutMs = LOAD_TIMEOUT_MS,
): FallbackSource {
  let mode: SourceMode | null = null
  return {
    get mode() {
      return mode
    },
    async list() {
      try {
        const tools = await withTimeout(primary.list(), timeoutMs)
        mode = 'live'
        return tools
      } catch {
        const tools = await fallback.list()
        mode = 'offline'
        return tools
      }
    },
    setRequireApproval(toolId, requireApproval) {
      return (mode === 'live' ? primary : fallback).setRequireApproval(toolId, requireApproval)
    },
    // Policies follow whichever source served the last `list()`, like the
    // toggles above, so an offline edit never pretends to reach the engine.
    ...(primary.listAgentPolicies || fallback.listAgentPolicies
      ? {
          listAgentPolicies: () =>
            ((mode === 'offline' ? undefined : primary.listAgentPolicies) ?? fallback.listAgentPolicies)!(),
        }
      : {}),
    ...(primary.putAgentPolicy || fallback.putAgentPolicy
      ? {
          putAgentPolicy: (agentRole: string, policy: AgentPolicyView) =>
            ((mode === 'offline' ? undefined : primary.putAgentPolicy) ?? fallback.putAgentPolicy)!(agentRole, policy),
        }
      : {}),
  }
}
