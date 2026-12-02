import { describe, expect, it, vi } from 'vitest'
import { createEngineAgentRun } from './engineAgentRun'

const SESSION = '33333333-3333-3333-3333-333333333333'

class FakeSocket {
  static OPEN = 1
  static instances: FakeSocket[] = []
  readyState = 0
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((m: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
  }
  send(text: string) {
    this.sent.push(JSON.parse(text))
  }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  receive(event: object) {
    this.onmessage?.({ data: JSON.stringify(event) })
  }
}

function makeFetch(runId: string) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ run_id: runId, session_id: SESSION, status: 'received' }), { status: 202 }),
  )
}

type HarnessedRun = ReturnType<typeof createEngineAgentRun> & { __registered?: () => string | null }

function kickoff(run: HarnessedRun, text: string, meta: { source: 'text' | 'voice' } = { source: 'text' }) {
  return run(text, {} as never, meta)
}

async function waitRegistered(run: HarnessedRun, runId: string) {
  await Promise.resolve()
  FakeSocket.instances[0].open()
  await vi.waitFor(() => expect(run.__registered?.()).toBe(runId))
}

describe('engineAgentRun', () => {
  it('startRun receives text and meta.source', async () => {
    FakeSocket.instances = []
    const fetchImpl = makeFetch('r-voice')
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION }) as HarnessedRun
    const pending = kickoff(run, 'open browser', { source: 'voice' })
    await waitRegistered(run, 'r-voice')
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toMatchObject({ text: 'open browser', source: 'voice' })
    FakeSocket.instances[0].receive({
      type: 'run.response',
      session_id: SESSION,
      run_id: 'r-voice',
      ts: 't',
      data: { speech: 'opened.', widgets: [] },
    })
    await expect(pending).resolves.toEqual({ text: 'opened.' })
  })

  it('ignores events for another run_id', async () => {
    FakeSocket.instances = []
    const fetchImpl = makeFetch('mine')
    const agent = { setAnchor: vi.fn() } as never
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION }) as HarnessedRun
    const pending = kickoff(run, 'hi')
    await waitRegistered(run, 'mine')
    FakeSocket.instances[0].receive({
      type: 'run.response',
      session_id: SESSION,
      run_id: 'other',
      ts: 't',
      data: { speech: 'nope', widgets: [] },
    })
    FakeSocket.instances[0].receive({
      type: 'run.response',
      session_id: SESSION,
      run_id: 'mine',
      ts: 't',
      data: { speech: 'yes', widgets: [] },
    })
    await expect(pending).resolves.toEqual({ text: 'yes' })
  })

  it('run.interrupt resolves with the prompt text', async () => {
    FakeSocket.instances = []
    const fetchImpl = makeFetch('r-int')
    const agent = {} as never
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION }) as HarnessedRun
    const pending = kickoff(run, 'delete everything')
    await waitRegistered(run, 'r-int')
    FakeSocket.instances[0].receive({
      type: 'run.interrupt',
      session_id: SESSION,
      run_id: 'r-int',
      ts: 't',
      data: { kind: 'confirm', message: 'Are you sure?', options: ['yes', 'no'] },
    })
    await expect(pending).resolves.toEqual({ text: 'Are you sure?' })
  })

  it('run.error rejects with its message', async () => {
    FakeSocket.instances = []
    const fetchImpl = makeFetch('r-err')
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION }) as HarnessedRun
    const pending = kickoff(run, 'boom')
    await waitRegistered(run, 'r-err')
    FakeSocket.instances[0].receive({
      type: 'run.error',
      session_id: SESSION,
      run_id: 'r-err',
      ts: 't',
      data: { error: { code: 'INTERNAL', message: 'kaboom', details: {} } },
    })
    await expect(pending).rejects.toThrow('kaboom')
  })

  it('failed startRun rejects', async () => {
    FakeSocket.instances = []
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'DOWN', message: 'no engine', details: {} } }), { status: 503 }))
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION })
    FakeSocket.instances[0].open()
    const pending = run('hi', {} as never, { source: 'text' })
    await expect(pending).rejects.toBeTruthy()
  })

  it('times out when no response arrives', async () => {
    FakeSocket.instances = []
    const fetchImpl = makeFetch('r-wait')
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION, timeoutMs: 50 }) as HarnessedRun
    const pending = kickoff(run, 'slow')
    const assertion = expect(pending).rejects.toThrow('run timed out')
    await waitRegistered(run, 'r-wait')
    await assertion
  }, 500)

  it('connect() is called once across several runs', async () => {
    FakeSocket.instances = []
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(async () => new Response(JSON.stringify({ run_id: 'a', session_id: SESSION, status: 'received' }), { status: 202 }))
      .mockImplementationOnce(async () => new Response(JSON.stringify({ run_id: 'b', session_id: SESSION, status: 'received' }), { status: 202 }))
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION }) as HarnessedRun
    const pendingA = kickoff(run, 'one')
    await waitRegistered(run, 'a')
    expect(FakeSocket.instances).toHaveLength(1)
    const pendingB = kickoff(run, 'two', { source: 'voice' })
    await waitRegistered(run, 'b')
    FakeSocket.instances[0].receive({ type: 'run.response', session_id: SESSION, run_id: 'a', ts: 't', data: { speech: 'A', widgets: [] } })
    FakeSocket.instances[0].receive({ type: 'run.response', session_id: SESSION, run_id: 'b', ts: 't', data: { speech: 'B', widgets: [] } })
    await expect(pendingA).resolves.toEqual({ text: 'A' })
    await expect(pendingB).resolves.toEqual({ text: 'B' })
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('two overlapping runs each get their own reply', async () => {
    FakeSocket.instances = []
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ run_id: 'x', session_id: SESSION, status: 'received' }), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ run_id: 'y', session_id: SESSION, status: 'received' }), { status: 202 }))
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION }) as HarnessedRun
    const px = kickoff(run, 'first')
    await waitRegistered(run, 'x')
    const py = kickoff(run, 'second')
    await waitRegistered(run, 'y')
    FakeSocket.instances[0].receive({ type: 'run.response', session_id: SESSION, run_id: 'y', ts: 't', data: { speech: 'second', widgets: [] } })
    FakeSocket.instances[0].receive({ type: 'run.response', session_id: SESSION, run_id: 'x', ts: 't', data: { speech: 'first', widgets: [] } })
    await expect(px).resolves.toEqual({ text: 'first' })
    await expect(py).resolves.toEqual({ text: 'second' })
  })

  it('run.completed without run.response resolves empty', async () => {
    FakeSocket.instances = []
    const fetchImpl = makeFetch('r-done')
    const run = createEngineAgentRun({ fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION }) as HarnessedRun
    const pending = kickoff(run, 'quiet')
    await waitRegistered(run, 'r-done')
    FakeSocket.instances[0].receive({ type: 'run.completed', session_id: SESSION, run_id: 'r-done', ts: 't', data: { status: 'ok' } })
    await expect(pending).resolves.toEqual({ text: '' })
  })

  it('onUiCommand maps open_app and close_app through the desktop', async () => {
    FakeSocket.instances = []
    const open = vi.fn()
    const close = vi.fn()
    const desktop = {
      open,
      close,
      getState: () => ({ instances: [], focusedId: null }),
    }
    const fetchImpl = makeFetch('r-ui')
    const run = createEngineAgentRun({ fetchImpl, desktop: desktop as never, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, sessionId: SESSION })
    void run('warm', {} as never, { source: 'text' })
    await Promise.resolve()
    const socket = FakeSocket.instances[0]
    socket.open()
    socket.receive({
      type: 'ui.command',
      session_id: SESSION,
      run_id: 'r-ui',
      ts: 't',
      data: { command_id: 'c1', action: 'open_app', app_id: 'settings', data: {} },
    })
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(0))
    expect(open).toHaveBeenCalledWith('settings')
    expect(socket.sent[0]).toMatchObject({ type: 'ui.command.ack', data: { ok: true } })

    socket.receive({
      type: 'ui.command',
      session_id: SESSION,
      run_id: 'r-ui',
      ts: 't',
      data: { command_id: 'c2', action: 'close_app', app_id: 'settings', data: {} },
    })
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(1))
    expect(close).toHaveBeenCalledWith('settings')

    socket.receive({
      type: 'ui.command',
      session_id: SESSION,
      run_id: 'r-ui',
      ts: 't',
      data: { command_id: 'c3', action: 'focus', app_id: 'settings', data: {} },
    })
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(2))
    expect(socket.sent[2]).toMatchObject({ data: { command_id: 'c3', ok: false } })
  })
})