// The roster seam. A source is either the bundled fixture (tests and offline
// development) or the live engine roster: `GET /api/v1/agents` to catch up,
// then `agent.updated` events (docs/agents-manager/agent-identity.md). Rows are
// exactly what the engine last reported - the widget never invents an agent,
// a status, or activity, and when the engine is unreachable the rows freeze.

import { createEngineClient } from '@/shell/agent/engineClient'
import { engineSessionId } from '@/shell/agent/engineSession'
import { publishRosterAggregate, type RosterDressing } from '@/shell/events/bus'
import type {
  AgentArtifact,
  AgentCommandVerb,
  AgentIdentity,
  AgentPermissions,
  AgentStatus,
  DutySchedule,
  Interrupt,
  MissedRunPolicy,
  RunView,
  ServerEvent,
} from '@/types/agentEvents'

export type RosterKind = 'fixture' | 'live'

/** What a roster row can ask its engine to do. `open` is not a command: it routes the row into `InterruptPanel` (#58). */
export type AgentVerb = AgentCommandVerb | 'open'

/**
 * - `fixture`: bundled data, never live.
 * - `connecting`: the first sync with the engine is pending.
 * - `live`: synced; events keep the rows current.
 * - `offline`: the connection dropped or the sync failed. Rows are frozen at
 *   `frozenAt` until the next successful sync.
 */
export type RosterConnection = 'fixture' | 'connecting' | 'live' | 'offline'

/** One engine agent as the widget renders it (an `AgentIdentity` with parsed times). */
export interface AgentRow {
  id: string
  /** supervisor | discovery | knowledge | desktop | recipe | duty */
  role: string
  label: string
  status: AgentStatus
  /** When the current status began (epoch ms). */
  since: number
  /** The run it works for; a duty's latest run, null before its first (#59). */
  runId: string | null
  /** What it is doing now, or how it ended. */
  activity: string
  updatedAt: number
  /** Scheduled duties only (#59). */
  duty: RowDuty | null
  /** Read-only per-agent tool narrowing (#61). */
  permissions: AgentPermissions | null
  /** Artifacts the agent produced (#60). */
  artifacts: AgentArtifact[]
}

/** A duty row's schedule, as the engine reports it (#59). */
export interface RowDuty {
  schedule: DutySchedule
  missedRun: MissedRunPolicy
  /** The next slot (epoch ms); null when nothing is left to run. */
  nextRunAt: number | null
  lastRunAt: number | null
}

export interface RosterSnapshot {
  rows: readonly AgentRow[]
  connection: RosterConnection
  /** When the roster stopped being live; elapsed times stop here. */
  frozenAt: number | null
}

export interface RosterSource {
  readonly kind: RosterKind
  /** The verb + interrupt seam (#57 / #58); null when the picture is frozen (fixture). */
  readonly commands: RosterCommands | null
  snapshot(): RosterSnapshot
  subscribe(listener: () => void): () => void
  /** Open the feed while a widget shows the roster. Returns the stop function. */
  start(): () => void
}

/**
 * Everything the roster may ask its engine to do (issues #57 / #58). The live
 * source wires these to the engine's per-agent command endpoints and the run
 * resume; rows stay engine-owned - commands never mutate them directly, the
 * `agent.updated` events that follow do.
 */
export interface RosterCommands {
  /** One roster verb on one agent. Rejects when the engine refuses (e.g. 409 on a status the verb does not fit). */
  command(agentId: string, verb: AgentCommandVerb): Promise<unknown>
  /** The run's pending interrupt: message + options for `InterruptPanel`. Null when nothing waits. */
  getInterrupt(runId: string): Promise<Interrupt | null>
  /** Answer a pending interrupt: "yes"/"no" for a confirm, text for a clarify. */
  resume(runId: string, answer: string | boolean): Promise<unknown>
}

export interface FeedHandlers {
  onEvent(event: ServerEvent): void
  onConnectionChange(connected: boolean): void
}

/** What the live roster needs from the engine. */
export interface RosterFeed {
  listAgents(): Promise<AgentIdentity[]>
  /** Open the event stream; returns close. */
  open(handlers: FeedHandlers): () => void
  /** Roster verbs -> the engine's per-agent command endpoints (#57). */
  command(agentId: string, verb: AgentCommandVerb): Promise<unknown>
  /** The run view carries the pending interrupt (#58). */
  getRun(runId: string): Promise<RunView>
  /** Answer a run.interrupt (#58). */
  resume(runId: string, answer: string | boolean): Promise<unknown>
}

/**
 * The verbs one row honestly offers its status (concepts.md §2: rows never
 * show a verb the engine cannot perform). Supervisors carry the run verbs;
 * task agents carry the verbs of their own bounded pass: `open` while
 * waiting, `cancel` while running or waiting, `retry` after a failure, and
 * `run_now` when planned work is idle. Cancelling a task stops its pass, not
 * its siblings or the run. A scheduled duty (#59) has one verb, `run_now`,
 * between runs (idle, or after a failed run), and `open` while its run waits
 * on a decision.
 */
export function verbsFor(row: Pick<AgentRow, 'role' | 'status'>): AgentVerb[] {
  if (row.role === 'duty') {
    switch (row.status) {
      case 'idle':
      case 'error': return ['run_now']
      case 'waiting': return ['open']
      default: return []
    }
  }
  if (row.role === 'supervisor') {
    switch (row.status) {
      case 'running': return ['pause', 'cancel']
      case 'paused': return ['resume', 'cancel']
      case 'waiting': return ['open', 'cancel']
      case 'error': return ['retry']
      default: return []
    }
  }
  switch (row.status) {
    case 'running': return ['cancel']
    case 'waiting': return ['open', 'cancel']
    case 'error': return ['retry', 'cancel']
    case 'idle': return ['run_now']
    default: return []
  }
}

export function toRow(agent: AgentIdentity): AgentRow {
  return {
    id: agent.agent_id,
    role: agent.role,
    label: agent.label,
    status: agent.status,
    since: Date.parse(agent.since),
    runId: agent.owner_run_id,
    activity: agent.last_activity,
    updatedAt: Date.parse(agent.updated_at),
    duty: agent.duty
      ? {
          schedule: agent.duty.schedule,
          missedRun: agent.duty.missed_run,
          nextRunAt: agent.duty.next_run_at ? Date.parse(agent.duty.next_run_at) : null,
          lastRunAt: agent.duty.last_run_at ? Date.parse(agent.duty.last_run_at) : null,
        }
      : null,
    permissions: agent.permissions ?? null,
    artifacts: agent.artifacts ?? [],
  }
}

const sameDuty = (a: RowDuty | null, b: RowDuty | null) =>
  a === b || (a !== null && b !== null &&
    a.nextRunAt === b.nextRunAt &&
    a.lastRunAt === b.lastRunAt &&
    a.missedRun === b.missedRun &&
    a.schedule.kind === b.schedule.kind &&
    a.schedule.at === b.schedule.at)

const sameArtifacts = (a: AgentRow['artifacts'], b: AgentRow['artifacts']) =>
  a.length === b.length && a.every((x, i) => x.artifact_id === b[i]?.artifact_id && x.path === b[i]?.path)

const samePermissions = (a: AgentPermissions | null, b: AgentPermissions | null) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

const sameRow = (a: AgentRow, b: AgentRow) =>
  a.status === b.status &&
  a.activity === b.activity &&
  a.since === b.since &&
  a.updatedAt === b.updatedAt &&
  a.label === b.label &&
  a.runId === b.runId &&
  sameDuty(a.duty, b.duty) &&
  sameArtifacts(a.artifacts, b.artifacts) &&
  samePermissions(a.permissions, b.permissions)

/**
 * Upsert by agent id. Returns the same array when nothing changed, and keeps
 * every other row object, so only the changed row re-renders. An event older
 * than the row (it was in flight while a newer snapshot arrived) is ignored.
 */
export function upsertRow(rows: readonly AgentRow[], row: AgentRow): readonly AgentRow[] {
  const index = rows.findIndex((current) => current.id === row.id)
  if (index < 0) return [...rows, row]
  const current = rows[index]
  if (row.updatedAt < current.updatedAt || sameRow(current, row)) return rows
  const copy = rows.slice()
  copy[index] = row
  return copy
}

/**
 * The catch-up list replaces the roster: agents the engine no longer knows
 * (e.g. after a restart) disappear. Events received since the socket opened
 * win over an older snapshot entry. Unchanged rows keep their object.
 */
export function mergeSnapshot(
  previous: readonly AgentRow[],
  snapshot: readonly AgentRow[],
  fresh: ReadonlyMap<string, AgentRow>,
): AgentRow[] {
  const before = new Map(previous.map((row) => [row.id, row]))
  const keep = (row: AgentRow) => {
    const old = before.get(row.id)
    return old && sameRow(old, row) ? old : row
  }
  const listed = new Set(snapshot.map((row) => row.id))
  const merged = snapshot.map((row) => {
    const live = fresh.get(row.id)
    return keep(live && live.updatedAt >= row.updatedAt ? live : row)
  })
  for (const row of fresh.values()) if (!listed.has(row.id)) merged.push(keep(row))
  return merged
}

function createStore(initial: RosterSnapshot) {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set(next: RosterSnapshot) {
      state = next
      publishAggregate(next.rows)
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** How long the fixture's make-believe engine takes to answer a verb: long
 *  enough that the optimistic flip is visible before the confirm lands. */
const FIXTURE_BEAT_MS = 600

export function fixtureRosterSource(agents: readonly AgentIdentity[] = fixtureAgents()): RosterSource {
  // The dummy rows ride a simulated engine: a verb answers after a short
  // beat, an interrupt answers from the waiting row's own message, and the
  // crew follows the decision. The badge keeps it honest - `fixture`, never
  // mistaken for a live feed, and never a fallback for a lost engine.
  let rows: AgentRow[] = agents.map(toRow)
  const listeners = new Set<() => void>()

  const emit = () => {
    publishAggregate(rows)
    for (const listener of [...listeners]) listener()
  }
  const settle = (id: string, status: AgentStatus, activity: string) => {
    const at = Date.now()
    rows = rows.map((row) =>
      row.id === id ? { ...row, status, activity, since: at, updatedAt: at } : row)
    snapshot = { rows, connection: 'fixture', frozenAt: null }
    emit()
  }
  const settleRun = (runId: string | null, status: AgentStatus, activity: string) => {
    const crew = rows.filter((row) => row.runId === runId
      && row.status !== 'done' && row.status !== 'error')
    for (const member of crew) settle(member.id, status, activity)
  }
  const beat = (work: () => void) =>
    new Promise<void>((resolve) => {
      window.setTimeout(() => { work(); resolve() }, FIXTURE_BEAT_MS)
    })

  // One stable snapshot object; replaced only when a verb settles a row,
  // so useSyncExternalStore sees "unchanged" between renders.
  let snapshot: RosterSnapshot = { rows, connection: 'fixture', frozenAt: null }

  const commands: RosterCommands = {
    command(agentId, verb) {
      const row = rows.find((candidate) => candidate.id === agentId)
      if (!row) return Promise.reject(new Error(`${agentId} is not on the fixture roster`))
      if (row.role === 'duty' && verb !== 'run_now') {
        return Promise.reject(new Error(`${agentId} is a scheduled duty; its one verb is run_now`))
      }
      switch (verb) {
        case 'pause':
          // The engine halts the whole run at the next node boundary: the
          // in-flight pass completes first, and nothing new is dispatched.
          // The dummy crew follows the same story (#57 pause semantics).
          return beat(() => {
            settle(agentId, 'paused', 'paused by the user')
            for (const task of rows.filter((r) => r.runId === row.runId
              && r.role !== 'supervisor' && r.status === 'running')) {
              settle(task.id, 'done', 'completed before the pause')
            }
          })
        case 'resume':
          // The run continues from its checkpoint: the supervisor answers,
          // then the remaining planned work is dispatched and the run
          // finishes - in the background, like the engine's graph would.
          return beat(() => settle(agentId, 'running', 'resumed by the user'))
            .then(() => {
              void beat(() => {
                for (const task of rows.filter((r) => r.runId === row.runId
                  && r.role !== 'supervisor' && r.status === 'idle')) {
                  settle(task.id, 'running', 'running the planned work')
                }
              }).then(() => beat(() => {
                for (const task of rows.filter((r) => r.runId === row.runId
                  && r.role !== 'supervisor' && r.status === 'running')) {
                  settle(task.id, 'done', 'completed after the resume')
                }
                settle(agentId, 'done', 'completed the run')
              }))
            })
        case 'cancel':
          // A task row stops its own pass; only a supervisor's cancel closes
          // the whole run (concepts.md §2: cancel is a per-agent verb).
          return beat(() => (row.role === 'supervisor'
            ? settleRun(row.runId, 'done', 'cancelled')
            : settle(agentId, 'done', 'cancelled')))
        case 'retry':
          return beat(() => settle(agentId, 'running', 'retrying the failed work'))
            .then(() => beat(() => settle(agentId, 'done', 'recovered on the retry')))
        case 'run_now':
          if (row.role === 'duty') {
            // A duty runs its request afresh, then stands idle until its
            // next slot (#59).
            return beat(() => settle(agentId, 'running', 'started by run now'))
              .then(() => beat(() => settle(agentId, 'idle', 'last run done: finished the duty')))
          }
          return beat(() => settle(agentId, 'running', 'running the planned work'))
            .then(() => beat(() => settle(agentId, 'done', 'finished the planned work')))
        default:
          return Promise.reject(new Error(`the fixture cannot perform ${verb}`))
      }
    },
    getInterrupt(runId) {
      const waiting = rows.find((row) => row.runId === runId && row.status === 'waiting')
      const interrupt: Interrupt | null = waiting
        ? { kind: 'confirm', message: waiting.activity, options: ['yes', 'no'] }
        : null
      return Promise.resolve(interrupt)
    },
    resume(runId, answer) {
      const waiting = rows.filter((row) => row.runId === runId && row.status === 'waiting')
      if (!waiting.length) return Promise.reject(new Error(`nothing waits on run ${runId}`))
      const approved = String(answer).toLowerCase() === 'yes'
      return beat(() => {
        for (const row of waiting) {
          settle(row.id, approved ? 'running' : 'error',
            approved ? 'user approved the action' : 'user rejected the action')
        }
      }).then(() => (approved
        ? beat(() => {
            for (const row of waiting) settle(row.id, 'done', 'completed the approved work')
          })
        : undefined))
    },
  }

  return {
    kind: 'fixture',
    commands,
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    start() {
      publishAggregate(rows)
      return () => {}
    },
  }
}

export function liveRosterSource(feed: RosterFeed = engineRosterFeed(), now = Date.now): RosterSource {
  const store = createStore({ rows: [], connection: 'connecting', frozenAt: null })
  // A shell-owned source can be started by the Desktop and by the widget at
  // the same time. One feed per source, refcounted, so no second socket opens.
  let stopFeed: (() => void) | null = null
  let users = 0

  const freeze = () => {
    const state = store.get()
    store.set({ ...state, connection: 'offline', frozenAt: state.frozenAt ?? now() })
  }

  const commands: RosterCommands = {
    command: (agentId, verb) => feed.command(agentId, verb),
    getInterrupt: async (runId) => (await feed.getRun(runId)).interrupt ?? null,
    resume: (runId, answer) => feed.resume(runId, answer),
  }

  return {
    kind: 'live',
    commands,
    snapshot: store.get,
    subscribe: store.subscribe,
    start() {
      users += 1
      const release = () => {
        users = Math.max(0, users - 1)
        if (users === 0 && stopFeed) {
          const stop = stopFeed
          stopFeed = null
          stop()
        }
      }
      if (stopFeed) return release // already streaming for another consumer

      let active = true
      publishAggregate(store.get().rows)
      let sync = 0
      // Agents reported by events since the socket opened.
      let fresh = new Map<string, AgentRow>()

      const close = feed.open({
        onEvent(event) {
          if (!active || event.type !== 'agent.updated') return
          const row = toRow(event.data)
          fresh.set(row.id, row)
          const state = store.get()
          const rows = upsertRow(state.rows, row)
          if (rows !== state.rows) store.set({ ...state, rows })
        },
        onConnectionChange(connected) {
          if (!active) return
          if (!connected) {
            sync += 1 // a sync still in flight belongs to the dropped socket
            freeze()
            return
          }
          fresh = new Map()
          const request = ++sync
          feed.listAgents().then(
            (agents) => {
              if (!active || request !== sync) return
              const rows = mergeSnapshot(store.get().rows, agents.map(toRow), fresh)
              store.set({ rows, connection: 'live', frozenAt: null })
            },
            () => {
              if (active && request === sync) freeze()
            },
          )
        },
      })

      stopFeed = () => {
        active = false
        close()
      }
      return release
    },
  }
}

/** The engine feed: REST catch-up plus a listen-only socket in the shell's session. */
export function engineRosterFeed(sessionId = engineSessionId()): RosterFeed {
  const rest = createEngineClient({ sessionId, observeOnly: true })
  return {
    listAgents: rest.listAgents,
    // The verb seam (#57): POST /api/v1/agents/{agent_id}/{verb} on the same REST surface.
    command: (agentId, verb) => rest.agentCommand(agentId, verb),
    getRun: rest.getRun,
    resume: (runId, answer) => rest.resume(runId, answer),
    open(handlers) {
      const client = createEngineClient({
        sessionId,
        observeOnly: true,
        onEvent: handlers.onEvent,
        onConnectionChange: handlers.onConnectionChange,
      })
      client.connect()
      return client.close
    },
  }
}

/**
 * Live everywhere except tests. `VITE_NEXUS_ROSTER=fixture` shows the bundled
 * roster for offline development; it is never a fallback for a lost engine.
 */
export function defaultRosterSource(): RosterSource {
  const fixture = import.meta.env.MODE === 'test' || import.meta.env.VITE_NEXUS_ROSTER === 'fixture'
  return fixture ? fixtureRosterSource() : liveRosterSource()
}

/**
 * Runs newest first; inside a run, the engine's creation order (the
 * supervisor, then its task agents). Labels repeat across runs ("supervisor"),
 * so the run grouping is what makes rows readable. Scheduled duties (#59) are
 * standing rows, not one run's crew: they follow, in creation order.
 */
export function orderRows(rows: readonly AgentRow[]): AgentRow[] {
  const runs = new Map<string | null, AgentRow[]>()
  const duties: AgentRow[] = []
  for (const row of rows) {
    if (row.role === 'duty') {
      duties.push(row)
      continue
    }
    const group = runs.get(row.runId)
    if (group) group.push(row)
    else runs.set(row.runId, [row])
  }
  return [...[...runs.values()].reverse().flat(), ...duties]
}

export function rosterCounts(rows: readonly AgentRow[]): Record<AgentStatus, number> {
  const counts: Record<AgentStatus, number> = { idle: 0, running: 0, waiting: 0, paused: 0, done: 0, error: 0 }
  for (const row of rows) counts[row.status] += 1
  return counts
}

/** The header's aggregate line: only what needs attention. Zero categories stay quiet. */
export function rosterSummary(rows: readonly AgentRow[]): string {
  const counts = rosterCounts(rows)
  const parts: string[] = []
  if (counts.running) parts.push(`${counts.running} running`)
  if (counts.waiting) parts.push(`${counts.waiting} waiting`)
  if (counts.paused) parts.push(`${counts.paused} paused`)
  if (counts.error) parts.push(`${counts.error} error`)
  return parts.length ? parts.join(' · ') : 'all quiet'
}

/** The orb's one aggregate: error wins, any active work next, otherwise quiet.
 *  `waiting` is active here because it is blocked on a human decision (#56). */
export function rosterDressing(rows: readonly AgentRow[]): RosterDressing {
  const counts = rosterCounts(rows)
  if (counts.error > 0) return 'error'
  if (counts.running > 0 || counts.waiting > 0) return 'working'
  return 'quiet'
}

/** Publish from the source's single exit point; rows stay engine-owned. */
function publishAggregate(rows: readonly AgentRow[]): void {
  publishRosterAggregate({ dressing: rosterDressing(rows), counts: rosterCounts(rows) })
}

/** `2m14s`, `40s`, `1h02m`; an em dash when there is nothing to time. */
export function formatElapsed(since: number | null, now = Date.now()): string {
  if (since === null) return '—'
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h${String(minutes % 60).padStart(2, '0')}m`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const pad2 = (value: number) => String(value).padStart(2, '0')

/**
 * A duty slot in local time (#59): `08:00` today, `Sat 08:00` within the
 * coming week, else `2026-12-24 08:00`. An em dash when there is none.
 */
export function formatSlot(at: number | null, now = Date.now()): string {
  if (at === null) return '—'
  const when = new Date(at)
  const time = `${pad2(when.getHours())}:${pad2(when.getMinutes())}`
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000)
  if (days === 0) return time
  if (days > 0 && days < 7) return `${WEEKDAYS[when.getDay()]} ${time}`
  return `${when.getFullYear()}-${pad2(when.getMonth() + 1)}-${pad2(when.getDate())} ${time}`
}

/** Runs covering every status, plus scheduled duties, in the contract's exact shape. */
export function fixtureAgents(now = Date.now()): AgentIdentity[] {
  const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString()
  const agent = (
    agent_id: string,
    role: string,
    label: string,
    status: AgentStatus,
    secondsAgo: number,
    owner_run_id: string,
    last_activity: string,
  ): AgentIdentity => ({
    agent_id,
    role,
    label,
    status,
    since: at(secondsAgo),
    owner_run_id,
    last_activity,
    updated_at: at(secondsAgo),
  })
  // The next local HH:MM after `now`, as the engine's scheduler computes it.
  const nextSlot = (slot: string) => {
    const [hours, minutes] = slot.split(':').map(Number)
    const next = new Date(now)
    next.setHours(hours, minutes, 0, 0)
    if (next.getTime() <= now) next.setDate(next.getDate() + 1)
    return next.toISOString()
  }
  const duty = (
    id: string,
    label: string,
    slot: string,
    owner_run_id: string | null,
    last_activity: string,
  ): AgentIdentity => ({
    ...agent(`duty:${id}`, 'duty', label, 'idle', 3600, '', last_activity),
    owner_run_id,
    duty: {
      duty_id: id,
      schedule: { kind: 'daily', at: slot },
      missed_run: 'skip',
      next_run_at: nextSlot(slot),
      last_run_at: owner_run_id ? at(20 * 3600) : null,
    },
  })

  // Dummy data for #60/#61: permissions are read-only on the row, and artifact
  // paths point at files that exist in the Files viewer's own fixture tree.
  const restricted: AgentPermissions = {
    denied_tools: ['open_application'],
    denied_capability_groups: ['network.web'],
    denied_arguments: [],
  }
  const reportArtifact: AgentArtifact = {
    artifact_id: 'artifact:research-report',
    path: 'fixture://artifacts/research-report.md',
    title: 'Research report',
    media_type: 'text/markdown',
  }
  const summaryArtifact: AgentArtifact = {
    artifact_id: 'artifact:run-summary',
    path: 'fixture://artifacts/run-summary.txt',
    title: 'Run summary',
    media_type: 'text/plain',
  }

  return [
    agent('supervisor:run-sync', 'supervisor', 'supervisor', 'error', 62, 'run-sync', 'source unreachable'),
    agent('task:req-sync:fetch', 'discovery', 'fetch the sync source', 'error', 62, 'run-sync', 'source unreachable'),
    agent('supervisor:run-open', 'supervisor', 'supervisor', 'waiting', 40, 'run-open',
      'Allow open_application (reversible_write) targeting app:browser'),
    agent('task:req-open:direct', 'recipe', 'Open application browser', 'waiting', 40, 'run-open',
      'Allow open_application (reversible_write) targeting app:browser'),
    agent('supervisor:run-research', 'supervisor', 'supervisor', 'running', 134, 'run-research',
      'summarize the latest notes on vector search'),
    agent('task:req-research:search', 'discovery', 'search the web for vector search notes', 'done', 95,
      'run-research', 'found three sources'),
    agent('task:req-research:read', 'knowledge', 'read and summarize three sources', 'running', 60,
      'run-research', 'read and summarize three sources'),
    {
      ...agent('task:req-research:save', 'desktop', 'save the summary to notes', 'idle', 134, 'run-research', 'planned'),
      permissions: restricted,
      artifacts: [reportArtifact, summaryArtifact],
    },
    agent('supervisor:run-digest', 'supervisor', 'supervisor', 'paused', 20, 'run-digest', 'paused by the user'),
    agent('task:req-digest:purge', 'desktop', 'purge the old cache files', 'idle', 500, 'run-digest', 'planned'),
    agent('supervisor:run-report', 'supervisor', 'supervisor', 'waiting', 75, 'run-report',
      'Allow document_create (reversible_write) targeting workspace:teapot-warmers'),
    {
      ...agent('task:req-report:report', 'knowledge', 'Create report: teapot warmers', 'waiting', 75, 'run-report',
        'Allow document_create (reversible_write) targeting workspace:teapot-warmers'),
      permissions: restricted,
    },
    agent('supervisor:run-tidy', 'supervisor', 'supervisor', 'done', 310, 'run-tidy', 'tidied the downloads folder'),
    {
      ...agent('task:req-tidy:direct', 'desktop', 'tidy the downloads folder', 'done', 280, 'run-tidy',
        'moved 12 stale files to the archive'),
      artifacts: [summaryArtifact],
    },
    // Scheduled duties (#59): standing rows, idle between runs.
    duty('morning', 'morning-brief', '08:00', null, 'daily at 08:00'),
    duty('nightly', 'nightly-sync', '07:00', 'run-nightly', 'last run done: synced 42 notes'),
  ]
}
