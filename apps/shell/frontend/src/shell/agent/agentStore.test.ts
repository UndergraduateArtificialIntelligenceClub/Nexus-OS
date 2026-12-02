import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechSink } from '../voice/speechSink'
import { createAgentStore, type AgentRun } from './agentStore'

// The agent store's voice hooks (#35): listening status, the run source, and ask's result.

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
})

afterEach(() => vi.useRealTimers())

describe('listening', () => {
  it('listen() shows listening; stopListening() settles back to idle', () => {
    const agent = createAgentStore(() => ({ text: 'ok' }))
    agent.listen()
    expect(agent.getState().status).toBe('listening')
    agent.stopListening()
    expect(agent.getState().status).toBe('idle')
  })

  it('stopListening() leaves other states alone (a reply already started)', () => {
    const agent = createAgentStore(() => ({ text: 'ok' }))
    agent.listen()
    agent.say('done.')
    agent.stopListening()
    expect(agent.getState().status).toBe('speaking')
  })
})

describe('ask', () => {
  it('passes the source to the run, defaulting to text', async () => {
    const run = vi.fn<AgentRun>(() => ({ text: 'ok' }))
    const agent = createAgentStore(run)
    await agent.ask('open notes')
    await agent.ask('open the browser', { source: 'voice' })
    expect(run.mock.calls[0][2]).toEqual({ source: 'text' })
    expect(run.mock.calls[1][2]).toEqual({ source: 'voice' })
  })

  it('resolves true for a reply, false when the run fails', async () => {
    const agent = createAgentStore((text) => (text === 'fail' ? Promise.reject(new Error('down')) : Promise.resolve({ text: 'ok' })))
    const pending = agent.ask('hello', { source: 'voice' })
    expect(agent.getState().status).toBe('thinking')
    await expect(pending).resolves.toBe(true)
    expect(agent.getState().status).toBe('speaking')

    await expect(agent.ask('fail', { source: 'voice' })).resolves.toBe(false)
    expect(agent.getState()).toMatchObject({ status: 'error', replyError: true })
  })

  it('a run that throws synchronously is a failed run, not a crash', async () => {
    const agent = createAgentStore(() => {
      throw new Error('boom')
    })
    await expect(agent.ask('hi')).resolves.toBe(false)
    expect(agent.getState().replyError).toBe(true)
  })

  it('ignores blank requests', async () => {
    const run = vi.fn<AgentRun>(() => ({ text: 'ok' }))
    const agent = createAgentStore(run)
    await expect(agent.ask('   ')).resolves.toBe(false)
    expect(run).not.toHaveBeenCalled()
  })
})

describe('speech sink', () => {
  function mockSink(speakImpl?: () => Promise<void>) {
    let phase: 'idle' | 'loading' | 'playing' = 'idle'
    const speak = vi.fn(
      speakImpl ?? (async () => {
        phase = 'playing'
        await new Promise<void>((r) => window.setTimeout(r, 2000))
        phase = 'idle'
      }),
    )
    const sink = {
      speak,
      stop: vi.fn(),
      muted: false,
      setMuted: vi.fn(),
      getState: () => ({ phase, degraded: false, muted: false }),
      subscribe: (fn: () => void) => {
        fn()
        return () => {}
      },
    }
    return { sink: sink as SpeechSink, speak }
  }

  it('with a sink, speaking lasts until speak resolves then goes idle', async () => {
    const { sink, speak } = mockSink()
    const agent = createAgentStore(() => ({ text: 'done.' }), { sink })
    agent.say('done.')
    expect(agent.getState().status).toBe('speaking')
    await vi.advanceTimersByTimeAsync(600)
    expect(agent.getState().status).toBe('speaking')
    await vi.advanceTimersByTimeAsync(2000)
    await Promise.resolve()
    expect(speak).toHaveBeenCalledWith('done.', { source: 'run' })
    expect(agent.getState().status).toBe('idle')
  })

  it('a fast sink still respects the visual minimum', async () => {
    const { sink } = mockSink(async () => {})
    const agent = createAgentStore(() => ({ text: 'hi' }), { sink })
    agent.say('hi')
    await vi.advanceTimersByTimeAsync(599)
    expect(agent.getState().status).toBe('speaking')
    await vi.advanceTimersByTimeAsync(1)
    await Promise.resolve()
    expect(agent.getState().status).toBe('idle')
  })

  it('a newer reply is not cut to idle when an older speak finishes', async () => {
    let release!: () => void
    const { sink } = mockSink(
      () =>
        new Promise<void>((r) => {
          release = r
        }),
    )
    const agent = createAgentStore(() => ({ text: 'x' }), { sink })
    agent.say('first')
    agent.say('second')
    expect(agent.getState().reply).toBe('second')
    release()
    await Promise.resolve()
    vi.advanceTimersByTime(2400)
    expect(agent.getState().status).toBe('speaking')
  })

  it('error replies are not spoken', async () => {
    const { sink, speak } = mockSink()
    const agent = createAgentStore(() => ({ text: 'x' }), { sink })
    agent.say({ text: 'nope', error: true })
    expect(speak).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1600)
    expect(agent.getState().status).toBe('idle')
  })

  it('a degraded sink still lets ask() resolve true', async () => {
    const { sink } = mockSink(async () => {})
    sink.getState = () => ({ phase: 'idle', degraded: true, muted: false })
    const agent = createAgentStore(() => Promise.resolve({ text: 'ok' }), { sink })
    await expect(agent.ask('hello')).resolves.toBe(true)
  })

  it('listen() during speaking switches to listening', () => {
    const { sink } = mockSink(async () => new Promise(() => {}))
    const agent = createAgentStore(() => ({ text: 'x' }), { sink })
    agent.say('talking')
    agent.listen()
    expect(agent.getState().status).toBe('listening')
  })

  it('without a sink keeps timer behaviour', () => {
    const agent = createAgentStore(() => ({ text: 'ok' }))
    agent.say('short reply here')
    vi.advanceTimersByTime(599)
    expect(agent.getState().status).toBe('speaking')
    vi.advanceTimersByTime(1)
    expect(agent.getState().status).toBe('idle')
  })
})
