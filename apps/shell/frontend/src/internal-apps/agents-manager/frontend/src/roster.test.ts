import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@/types/agentEvents'
import {
  defaultRosterSource,
  engineRosterFeed,
  fixtureAgents,
  fixtureRosterSource,
  formatElapsed,
  formatSlot,
  liveRosterSource,
  mergeSnapshot,
  orderRows,
  rosterCounts,
  rosterDressing,
  rosterSummary,
  toRow,
  upsertRow,
  verbsFor,
} from './roster'
import { getRosterAggregate, resetRosterAggregate, subscribeRosterAggregate, type RosterDressing } from '@/shell/events/bus'
import { T0, agent, fakeFeed, updated } from './testFeed'

const T1 = '2026-11-23T10:00:05Z'
const T2 = '2026-11-23T10:00:09Z'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('fixture roster', () => {
  it('uses the identity contract shape and covers every status', () => {
    const agents = fixtureAgents(Date.parse(T0))
    const keys = ['agent_id', 'label', 'last_activity', 'owner_run_id', 'role', 'since', 'status', 'updated_at']
    for (const item of agents) {
      // Duty rows (#59) add their schedule; #60/#61 fixtures may also carry
      // optional artifacts and read-only permissions on the bare identity.
      const allowed = [
        ...keys,
        ...(item.role === 'duty' ? ['duty'] : []),
        ...(item.permissions ? ['permissions'] : []),
        ...(item.artifacts ? ['artifacts'] : []),
      ].sort()
      expect(Object.keys(item).sort()).toEqual(allowed)
    }
    const duties = agents.filter((item) => item.role === 'duty')
    expect(duties.map((item) => item.agent_id)).toEqual(['duty:morning', 'duty:nightly'])
    for (const item of duties) {
      expect(Object.keys(item.duty!).sort()).toEqual(
        ['duty_id', 'last_run_at', 'missed_run', 'next_run_at', 'schedule'],
      )
      // The next run agrees with the daily slot, as the engine computes it.
      const next = new Date(item.duty!.next_run_at!)
      expect(`${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')}`)
        .toBe(item.duty!.schedule.at)
      expect(next.getTime()).toBeGreaterThan(Date.parse(T0))
    }
    expect(duties[0].owner_run_id).toBeNull() // never ran yet
    expect(new Set(agents.map((item) => item.status))).toEqual(
      new Set(['idle', 'running', 'waiting', 'paused', 'done', 'error']),
    )
  })

  it('simulates the engine behind its dummy rows: verbs drive them (#57)', async () => {
    const source = fixtureRosterSource()
    expect(source.kind).toBe('fixture')
    expect(source.snapshot().connection).toBe('fixture')
    expect(source.commands).not.toBeNull()
    const before = source.snapshot().rows
    source.start()()
    expect(source.snapshot().rows).toBe(before) // quiet until a verb lands

    await source.commands!.command('supervisor:run-research', 'pause')
    let row = source.snapshot().rows.find((r) => r.id === 'supervisor:run-research')
    expect(row?.status).toBe('paused')
    expect(row?.activity).toBe('paused by the user')
    // Pausing the run pauses its work: the in-flight pass completes first
    // (#57 semantics), the planned task is never dispatched.
    const read = source.snapshot().rows.find((r) => r.id === 'task:req-research:read')
    expect(read?.status).toBe('done')
    expect(read?.activity).toBe('completed before the pause')
    const save = source.snapshot().rows.find((r) => r.id === 'task:req-research:save')
    expect(save?.status).toBe('idle')

    await source.commands!.command('supervisor:run-research', 'resume')
    row = source.snapshot().rows.find((r) => r.id === 'supervisor:run-research')
    expect(row?.status).toBe('running')
    expect(row?.activity).toBe('resumed by the user')

    // the interrupt answers from the waiting row's own message
    const interrupt = await source.commands!.getInterrupt('run-open')
    expect(interrupt?.kind).toBe('confirm')
    expect(interrupt?.message).toContain('Allow open_application')

    // deny is a clean failure for the whole waiting crew (#58)
    await source.commands!.resume('run-open', 'no')
    const crew = source.snapshot().rows.filter((r) => r.runId === 'run-open')
    for (const member of crew) {
      expect(member.status).toBe('error')
      expect(member.activity).toBe('user rejected the action')
    }

    // approve continues the other waiting run to completion (#58)
    await source.commands!.resume('run-report', 'yes')
    const report = source.snapshot().rows.filter((r) => r.runId === 'run-report')
    expect(report.length).toBe(2)
    for (const member of report) {
      expect(member.status).toBe('done')
      expect(member.activity).toBe('completed the approved work')
    }
  })

  it("runs a dummy duty now and stands it idle again; a duty's other verbs are refused (#59)", async () => {
    const source = fixtureRosterSource(fixtureAgents(Date.parse(T0)))
    const duty = () => source.snapshot().rows.find((r) => r.id === 'duty:morning')!

    await expect(source.commands!.command('duty:morning', 'cancel')).rejects.toThrow(/run_now/)
    const run = source.commands!.command('duty:morning', 'run_now')
    await vi.waitFor(() => expect(duty().status).toBe('running'))
    expect(duty().activity).toBe('started by run now')
    await run
    expect(duty().status).toBe('idle')
    expect(duty().activity).toBe('last run done: finished the duty')
  })

  it('is the default source under test', () => {
    expect(defaultRosterSource().kind).toBe('fixture')
  })
})

describe('verbs', () => {
  const row = (role: string, status: AgentStatus) => ({ role, status })

  it('offers each row only what its status can honestly perform', () => {
    // Supervisors carry the run verbs (concepts.md §2 row anatomy).
    expect(verbsFor(row('supervisor', 'running'))).toEqual(['pause', 'cancel'])
    expect(verbsFor(row('supervisor', 'paused'))).toEqual(['resume', 'cancel'])
    expect(verbsFor(row('supervisor', 'waiting'))).toEqual(['open', 'cancel'])
    expect(verbsFor(row('supervisor', 'error'))).toEqual(['retry'])
    expect(verbsFor(row('supervisor', 'done'))).toEqual([])
    // Task agents carry their own pass: open while waiting, cancel while
    // running or waiting, retry after failure, run now while planned.
    expect(verbsFor(row('discovery', 'waiting'))).toEqual(['open', 'cancel'])
    expect(verbsFor(row('recipe', 'error'))).toEqual(['retry', 'cancel'])
    expect(verbsFor(row('knowledge', 'idle'))).toEqual(['run_now'])
    expect(verbsFor(row('desktop', 'running'))).toEqual(['cancel'])
    expect(verbsFor(row('recipe', 'done'))).toEqual([])
  })

  it('gives a scheduled duty run now between runs and open while it waits (#59)', () => {
    expect(verbsFor(row('duty', 'idle'))).toEqual(['run_now'])
    expect(verbsFor(row('duty', 'error'))).toEqual(['run_now'])
    expect(verbsFor(row('duty', 'waiting'))).toEqual(['open'])
    // A run in flight belongs to its run; the duty waits for it (debounced).
    expect(verbsFor(row('duty', 'running'))).toEqual([])
    expect(verbsFor(row('duty', 'paused'))).toEqual([])
  })
})

describe('rows', () => {
  it('parses the wire identity', () => {
    expect(toRow(agent('task:a', { since: T0, updated_at: T1, last_activity: 'planned' }))).toEqual({
      id: 'task:a',
      role: 'recipe',
      label: 'task:a',
      status: 'running',
      since: Date.parse(T0),
      runId: 'run-1',
      activity: 'planned',
      updatedAt: Date.parse(T1),
      duty: null,
      permissions: null,
      artifacts: [],
    })
  })

  it('parses a duty row: its schedule, next run and policy (#59)', () => {
    const duty = toRow(agent('duty:d1', {
      role: 'duty',
      status: 'idle',
      owner_run_id: null,
      duty: {
        duty_id: 'd1',
        schedule: { kind: 'daily', at: '08:00' },
        missed_run: 'run_on_boot',
        next_run_at: T2,
        last_run_at: null,
      },
    }))
    expect(duty.runId).toBeNull()
    expect(duty.duty).toEqual({
      schedule: { kind: 'daily', at: '08:00' },
      missedRun: 'run_on_boot',
      nextRunAt: Date.parse(T2),
      lastRunAt: null,
    })
  })

  it('keeps a duty update that only moves its next run (#59)', () => {
    const info = { duty_id: 'd1', schedule: { kind: 'daily' as const, at: '08:00' },
      missed_run: 'skip' as const, next_run_at: T1, last_run_at: null }
    const before = toRow(agent('duty:d1', { role: 'duty', status: 'idle', duty: info }))
    const moved = toRow(agent('duty:d1', { role: 'duty', status: 'idle', duty: { ...info, next_run_at: T2 } }))
    const rows = upsertRow([before], moved)
    expect(rows[0]).toBe(moved)
    expect(upsertRow(rows, toRow(agent('duty:d1', { role: 'duty', status: 'idle', duty: { ...info, next_run_at: T2 } }))))
      .toBe(rows)
  })

  it('counts and summarizes only what needs attention', () => {
    const rows = fixtureAgents().map(toRow)
    expect(rosterCounts(rows)).toEqual({ idle: 4, running: 2, waiting: 4, paused: 1, done: 3, error: 2 })
    expect(rosterSummary(rows)).toBe('2 running · 4 waiting · 1 paused · 2 error')
    expect(rosterSummary([toRow(agent('a', { status: 'done' }))])).toBe('all quiet')
  })

  it('dresses the orb from the aggregate: error > working > quiet (#56)', () => {
    const row = (status: AgentStatus) => toRow(agent(`task:${status}`, { status }))
    expect(rosterDressing([])).toBe('quiet')
    expect(rosterDressing([row('idle'), row('done'), row('paused')])).toBe('quiet')
    expect(rosterDressing([row('running'), row('waiting')])).toBe('working')
    expect(rosterDressing([row('waiting')])).toBe('working')
    expect(rosterDressing([row('running'), row('error')])).toBe('error')
  })

  it('publishes dressing changes to the shell bus (#56)', async () => {
    resetRosterAggregate()
    try {
      const seen: RosterDressing[] = []
      const unsubscribe = subscribeRosterAggregate((a) => seen.push(a.dressing))
      const source = fixtureRosterSource(fixtureAgents(Date.parse(T0)).slice(0, 1))
      const stop = source.start()
      expect(seen).toEqual(['error'])
      expect(getRosterAggregate()?.counts.error).toBe(1)

      await source.commands!.command('supervisor:run-sync', 'retry')
      expect(seen).toEqual(['error', 'working', 'quiet'])
      expect(getRosterAggregate()?.dressing).toBe('quiet')
      stop()
      unsubscribe()
    } finally {
      resetRosterAggregate()
    }
  })

  it('formats elapsed time', () => {
    expect(formatElapsed(null, 1_000)).toBe('—')
    expect(formatElapsed(950_000, 1_000_000)).toBe('50s')
    expect(formatElapsed(866_000, 1_000_000)).toBe('2m14s')
    expect(formatElapsed(0, 3_661_000)).toBe('1h01m')
  })

  it('groups rows by run, newest run first, creation order inside a run', () => {
    const rows = [
      agent('supervisor:run-1'),
      agent('task:1a'),
      agent('supervisor:run-2', { owner_run_id: 'run-2' }),
      agent('task:1b'),
      agent('task:2a', { owner_run_id: 'run-2' }),
    ].map(toRow)
    expect(orderRows(rows).map((row) => row.id)).toEqual([
      'supervisor:run-2',
      'task:2a',
      'supervisor:run-1',
      'task:1a',
      'task:1b',
    ])
  })

  it('lists scheduled duties after the runs, never inside the run they last started (#59)', () => {
    const rows = [
      agent('duty:early', { role: 'duty', owner_run_id: 'run-1' }),
      agent('supervisor:run-1'),
      agent('duty:late', { role: 'duty', owner_run_id: null }),
      agent('supervisor:run-2', { owner_run_id: 'run-2' }),
    ].map(toRow)
    expect(orderRows(rows).map((row) => row.id)).toEqual([
      'supervisor:run-2',
      'supervisor:run-1',
      'duty:early',
      'duty:late',
    ])
  })

  it('formats a duty slot in local time (#59)', () => {
    const now = new Date(2026, 11, 4, 6, 0).getTime() // a Friday, local time
    expect(formatSlot(null, now)).toBe('—')
    expect(formatSlot(new Date(2026, 11, 4, 8, 0).getTime(), now)).toBe('08:00')
    expect(formatSlot(new Date(2026, 11, 5, 7, 5).getTime(), now)).toBe('Sat 07:05')
    expect(formatSlot(new Date(2026, 11, 24, 8, 0).getTime(), now)).toBe('2026-12-24 08:00')
    expect(formatSlot(new Date(2026, 11, 3, 8, 0).getTime(), now)).toBe('2026-12-03 08:00')
  })
})

describe('upsertRow', () => {
  const rows = [toRow(agent('a')), toRow(agent('b'))]

  it('appends a new agent and replaces only the changed row', () => {
    expect(upsertRow(rows, toRow(agent('c'))).map((row) => row.id)).toEqual(['a', 'b', 'c'])

    const next = upsertRow(rows, toRow(agent('b', { status: 'done', updated_at: T1 })))
    expect(next[1].status).toBe('done')
    expect(next[0]).toBe(rows[0])
  })

  it('returns the same array for a repeat or an older event', () => {
    expect(upsertRow(rows, toRow(agent('a')))).toBe(rows)
    const newer = upsertRow(rows, toRow(agent('a', { status: 'done', updated_at: T2 })))
    expect(upsertRow(newer, toRow(agent('a', { status: 'waiting', updated_at: T1 })))).toBe(newer)
  })
})

describe('mergeSnapshot', () => {
  it('drops agents the engine no longer lists and keeps unchanged row objects', () => {
    const previous = [toRow(agent('a')), toRow(agent('gone'))]
    const merged = mergeSnapshot(previous, [toRow(agent('a'))], new Map())
    expect(merged.map((row) => row.id)).toEqual(['a'])
    expect(merged[0]).toBe(previous[0])
  })

  it('lets events received during the sync win over an older snapshot entry', () => {
    const fresh = new Map([
      ['a', toRow(agent('a', { status: 'done', updated_at: T2 }))],
      ['new', toRow(agent('new', { updated_at: T2 }))],
    ])
    const merged = mergeSnapshot([], [toRow(agent('a', { updated_at: T1 }))], fresh)
    expect(merged.map((row) => [row.id, row.status])).toEqual([
      ['a', 'done'],
      ['new', 'running'],
    ])
  })
})

describe('live roster source', () => {
  it('opens one feed when both the shell and the widget start it (#56)', () => {
    const harness = fakeFeed()
    const source = liveRosterSource(harness.feed)
    const stopShell = source.start()
    const stopWidget = source.start()
    stopWidget()
    expect(harness.close).not.toHaveBeenCalled()
    stopShell()
    expect(harness.close).toHaveBeenCalledTimes(1)
  })

  it('syncs on connect, then folds agent.updated events', async () => {
    const harness = fakeFeed()
    const source = liveRosterSource(harness.feed)
    const listener = vi.fn()
    source.subscribe(listener)
    source.start()

    expect(source.snapshot()).toMatchObject({ rows: [], connection: 'connecting' })
    harness.connect(true)
    harness.lists[0].resolve([agent('supervisor:run-1')])
    await flush()
    expect(source.snapshot()).toMatchObject({ connection: 'live', frozenAt: null })
    expect(source.snapshot().rows.map((row) => row.id)).toEqual(['supervisor:run-1'])

    harness.emit(updated(agent('task:1', { updated_at: T1, last_activity: 'Open application browser' })))
    expect(source.snapshot().rows.map((row) => row.activity)).toEqual(['working', 'Open application browser'])

    const calls = listener.mock.calls.length
    harness.emit({ type: 'agent.state', session_id: 'session', run_id: 'run-1', ts: T1, data: { state: 'thinking' } })
    harness.emit(updated(agent('task:1', { updated_at: T1, last_activity: 'Open application browser' })))
    expect(listener).toHaveBeenCalledTimes(calls)
  })

  it('freezes the last known rows when the connection drops, and resyncs on reconnect', async () => {
    const harness = fakeFeed()
    let clock = 5_000
    const source = liveRosterSource(harness.feed, () => clock)
    source.start()
    harness.connect(true)
    harness.lists[0].resolve([agent('a'), agent('b')])
    await flush()

    harness.connect(false)
    expect(source.snapshot()).toMatchObject({ connection: 'offline', frozenAt: 5_000 })
    expect(source.snapshot().rows.map((row) => row.id)).toEqual(['a', 'b'])

    clock = 9_000
    harness.connect(false) // a failed retry keeps the original freeze time
    expect(source.snapshot().frozenAt).toBe(5_000)

    harness.connect(true)
    expect(source.snapshot().connection).toBe('offline') // still frozen until the sync lands
    harness.lists[1].resolve([agent('b', { status: 'done', updated_at: T1 })])
    await flush()
    expect(source.snapshot()).toMatchObject({ connection: 'live', frozenAt: null })
    expect(source.snapshot().rows.map((row) => [row.id, row.status])).toEqual([['b', 'done']])
  })

  it('goes offline when the catch-up list fails, and ignores a sync from a dropped socket', async () => {
    const harness = fakeFeed()
    const source = liveRosterSource(harness.feed, () => 1_000)
    source.start()

    harness.connect(true)
    harness.lists[0].reject(new Error('HTTP 500'))
    await flush()
    expect(source.snapshot()).toMatchObject({ connection: 'offline', frozenAt: 1_000 })

    harness.connect(true)
    harness.connect(false)
    harness.lists[1].resolve([agent('stale')])
    await flush()
    expect(source.snapshot()).toMatchObject({ rows: [], connection: 'offline' })
  })

  it('closes the feed on stop and ignores anything after it', async () => {
    const harness = fakeFeed()
    const source = liveRosterSource(harness.feed)
    const stop = source.start()
    harness.connect(true)
    stop()
    expect(harness.close).toHaveBeenCalledTimes(1)

    harness.lists[0].resolve([agent('late')])
    harness.emit(updated(agent('late')))
    harness.connect(false)
    await flush()
    expect(source.snapshot()).toMatchObject({ rows: [], connection: 'connecting' })
  })

  it('wires the verb and interrupt seam (#57 / #58) to the feed', async () => {
    const harness = fakeFeed()
    const source = liveRosterSource(harness.feed)
    const commands = source.commands
    expect(commands).not.toBeNull()

    await commands!.command('supervisor:run-1', 'pause')
    expect(harness.feed.command).toHaveBeenCalledWith('supervisor:run-1', 'pause')

    await commands!.getInterrupt('run-1')
    expect(harness.feed.getRun).toHaveBeenCalledWith('run-1')

    await commands!.resume('run-1', 'yes')
    expect(harness.feed.resume).toHaveBeenCalledWith('run-1', 'yes')
  })
})

describe('engineRosterFeed', () => {
  const SESSION = '33333333-3333-3333-3333-333333333333'

  class FakeSocket {
    static OPEN = 1
    static instances: FakeSocket[] = []
    readyState = 0
    sent: string[] = []
    onopen: (() => void) | null = null
    onmessage: ((m: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    constructor(readonly url: string) {
      FakeSocket.instances.push(this)
    }
    send(text: string) {
      this.sent.push(text)
    }
    close() {
      this.readyState = 3
      this.onclose?.()
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists and listens in the given session without ever answering on the socket', async () => {
    FakeSocket.instances = []
    vi.stubGlobal('WebSocket', FakeSocket)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ agents: [agent('a')] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const feed = engineRosterFeed(SESSION)
    const onEvent = vi.fn()
    const onConnectionChange = vi.fn()
    const close = feed.open({ onEvent, onConnectionChange })

    const socket = FakeSocket.instances[0]
    expect(socket.url).toBe(`ws://127.0.0.1:8000/api/v1/ws?session_id=${SESSION}`)
    socket.readyState = 1
    socket.onopen?.()
    expect(onConnectionChange).toHaveBeenCalledWith(true)

    const command = { type: 'ui.command', session_id: SESSION, run_id: 'r1', ts: T0, data: { command_id: 'c1', action: 'open_app', app_id: null, data: {} } }
    socket.onmessage?.({ data: JSON.stringify(command) })
    await flush()
    expect(onEvent).toHaveBeenCalledWith(command)
    expect(socket.sent).toEqual([])

    await expect(feed.listAgents()).resolves.toEqual([agent('a')])
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(`http://127.0.0.1:8000/api/v1/agents?session_id=${SESSION}`)

    close()
    expect(onConnectionChange).toHaveBeenLastCalledWith(false)
  })
})
