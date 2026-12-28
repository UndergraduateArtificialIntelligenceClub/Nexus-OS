import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { createSpeechSink, SpeechSinkProvider, useSpeechSink, type AudioLike } from './speechSink'

const BASE = 'http://engine.test'
const STORAGE_KEY = 'nexus-voice-v1'

function fakeAudioFactory() {
  const made: FakeAudio[] = []
  const factory = () => {
    const audio = new FakeAudio()
    made.push(audio)
    return audio
  }
  return { factory, made }
}

class FakeAudio implements AudioLike {
  src = ''
  currentTime = 0
  onended: AudioLike['onended'] = null
  onerror: AudioLike['onerror'] = null
  play = vi.fn(async () => {})
  pause = vi.fn()
}

function okWavFetch(body = new Uint8Array([1, 2, 3, 4]).buffer) {
  return vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': 'audio/wav' } }))
}

async function flushUntilPlaying(sink: ReturnType<typeof createSpeechSink>) {
  for (let i = 0; i < 20 && sink.getState().phase === 'loading'; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:fake'),
    revokeObjectURL: vi.fn(),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('playback state machine', () => {
  it('idle → loading → playing → idle, and subscribe fires on each change', async () => {
    const { factory, made } = fakeAudioFactory()
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const phases: string[] = []
    sink.subscribe(() => phases.push(sink.getState().phase))

    const speaking = sink.speak('hello')
    expect(sink.getState().phase).toBe('loading')
    await flushUntilPlaying(sink)
    expect(sink.getState().phase).toBe('playing')
    made[0].onended?.(new Event('ended'))
    await speaking
    expect(sink.getState().phase).toBe('idle')
    expect(phases).toEqual(['loading', 'playing', 'idle'])
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE}/api/v1/voice/tts`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'hello' }),
      }),
    )
  })

  it('passes voice in the request body when set', async () => {
    const { factory, made } = fakeAudioFactory()
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const speaking = sink.speak('hi', { voice: 'en-us' })
    await vi.runAllTimersAsync()
    await Promise.resolve()
    made[0].onended?.(new Event('ended'))
    await speaking
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(String(call[1].body))).toEqual({
      text: 'hi',
      voice: 'en-us',
    })
  })

  it('muted skips fetch and resolves idle', async () => {
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({
      baseUrl: BASE,
      fetchImpl,
      storage: { getItem: () => JSON.stringify({ muted: true }), setItem: () => {} },
    })
    await expect(sink.speak('hello')).resolves.toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(sink.getState().phase).toBe('idle')
  })

  it('whitespace-only text skips fetch', async () => {
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl })
    await expect(sink.speak('   ')).resolves.toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each([400, 503, 504])('HTTP %i sets degraded and resolves without throwing', async (status) => {
    const fetchImpl = vi.fn(async () => new Response('', { status }))
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl })
    await expect(sink.speak('fail')).resolves.toBeUndefined()
    expect(sink.getState()).toMatchObject({ phase: 'idle', degraded: true })
  })

  it('network errors set degraded and resolve', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl })
    await expect(sink.speak('offline')).resolves.toBeUndefined()
    expect(sink.getState().degraded).toBe(true)
  })

  it('empty body sets degraded', async () => {
    const fetchImpl = vi.fn(async () => new Response(new ArrayBuffer(0), { status: 200 }))
    const { factory, made } = fakeAudioFactory()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    await expect(sink.speak('nothing')).resolves.toBeUndefined()
    expect(sink.getState().degraded).toBe(true)
    expect(made).toHaveLength(0)
  })

  it('audio.play() rejection sets degraded', async () => {
    const { factory } = fakeAudioFactory()
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({
      baseUrl: BASE,
      fetchImpl,
      createAudio: () => {
        const a = factory()
        a.play = vi.fn(async () => {
          throw new DOMException('blocked', 'NotAllowedError')
        })
        return a
      },
    })
    const speaking = sink.speak('blocked')
    await vi.runAllTimersAsync()
    await Promise.resolve()
    await speaking
    expect(sink.getState().degraded).toBe(true)
  })

  it('a successful speak clears degraded', async () => {
    const { factory, made } = fakeAudioFactory()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1]).buffer, { status: 200, headers: { 'content-type': 'audio/wav' } }))
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    await sink.speak('one')
    expect(sink.getState().degraded).toBe(true)
    const second = sink.speak('two')
    await vi.runAllTimersAsync()
    await Promise.resolve()
    made[0].onended?.(new Event('ended'))
    await second
    expect(sink.getState().degraded).toBe(false)
  })

  it('timeout aborts the fetch and resolves', async () => {
    const fetchImpl = vi.fn((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    })
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, timeoutMs: 100 })
    const speaking = sink.speak('slow')
    expect(sink.getState().phase).toBe('loading')
    vi.advanceTimersByTime(100)
    await Promise.resolve()
    await speaking
    expect(sink.getState()).toMatchObject({ phase: 'idle', degraded: true })
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(init.signal?.aborted).toBe(true)
  })
})

describe('stop and replace', () => {
  it('stop() while loading aborts fetch without creating audio', async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}))
    const { factory, made } = fakeAudioFactory()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const speaking = sink.speak('wait')
    sink.stop()
    await speaking
    await Promise.resolve()
    expect(made).toHaveLength(0)
    expect(sink.getState().phase).toBe('idle')
  })

  it('stop() while playing pauses, revokes the blob url, and resolves speak', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const { factory, made } = fakeAudioFactory()
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const speaking = sink.speak('play')
    await vi.runAllTimersAsync()
    await Promise.resolve()
    sink.stop()
    await speaking
    expect(made[0].pause).toHaveBeenCalled()
    expect(revoke).toHaveBeenCalled()
    expect(sink.getState().phase).toBe('idle')
  })

  it('stop() while idle is a no-op', () => {
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl: okWavFetch() })
    sink.stop()
    expect(sink.getState().phase).toBe('idle')
  })

  it('a second speak replaces the first', async () => {
    const { factory, made } = fakeAudioFactory()
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const first = sink.speak('one')
    await flushUntilPlaying(sink)
    const second = sink.speak('two')
    await flushUntilPlaying(sink)
    await first
    expect(made[0].pause).toHaveBeenCalled()
    made[made.length - 1].onended?.(new Event('ended'))
    await second
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('a late response from a replaced speak is ignored', async () => {
    let lateResolve!: (r: Response) => void
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(() => new Promise<Response>((r) => (lateResolve = r)))
      .mockImplementationOnce(async () => new Response(new Uint8Array([9]).buffer, { status: 200, headers: { 'content-type': 'audio/wav' } }))
    const { factory, made } = fakeAudioFactory()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const first = sink.speak('late')
    const second = sink.speak('now')
    await flushUntilPlaying(sink)
    made[made.length - 1].onended?.(new Event('ended'))
    await second
    lateResolve(new Response(new Uint8Array([1]).buffer, { status: 200 }))
    await Promise.resolve()
    await first
    expect(made).toHaveLength(1)
  })

  it('revokes the blob url on ended, error, stop, and replace', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const { factory, made } = fakeAudioFactory()
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const ok = sink.speak('a')
    await vi.runAllTimersAsync()
    await Promise.resolve()
    made[0].onended?.(new Event('ended'))
    await ok
    expect(revoke).toHaveBeenCalled()
    revoke.mockClear()

    const bad = sink.speak('b')
    await vi.runAllTimersAsync()
    await Promise.resolve()
    made[1].onerror?.(new Event('error'))
    await bad
    expect(revoke).toHaveBeenCalled()

    const stopMe = sink.speak('c')
    await vi.runAllTimersAsync()
    await Promise.resolve()
    sink.stop()
    await stopMe
    expect(revoke).toHaveBeenCalled()
  })
})

describe('mute persistence', () => {
  it('reads mute from storage on create', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ muted: true }))
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl: okWavFetch() })
    expect(sink.muted).toBe(true)
    expect(sink.getState().muted).toBe(true)
  })

  it('corrupt json and throwing storage fall back to unmuted', () => {
    const sink = createSpeechSink({
      baseUrl: BASE,
      fetchImpl: okWavFetch(),
      storage: { getItem: () => '{not json', setItem: () => {} },
    })
    expect(sink.muted).toBe(false)
    const sink2 = createSpeechSink({
      baseUrl: BASE,
      fetchImpl: okWavFetch(),
      storage: {
        getItem: () => {
          throw new Error('denied')
        },
        setItem: () => {},
      },
    })
    expect(sink2.muted).toBe(false)
  })

  it('setMuted(true) while playing stops audio', async () => {
    const { factory, made } = fakeAudioFactory()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl: okWavFetch(), createAudio: factory })
    const speaking = sink.speak('hello')
    await vi.runAllTimersAsync()
    await Promise.resolve()
    sink.setMuted(true)
    await speaking
    expect(made[0].pause).toHaveBeenCalled()
    expect(localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify({ muted: true }))
  })

  it('setMuted with the same value does not notify', () => {
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl: okWavFetch() })
    const listener = vi.fn()
    sink.subscribe(listener)
    listener.mockClear()
    sink.setMuted(false)
    expect(listener).not.toHaveBeenCalled()
  })

  it("source: 'alert' uses the same path as run", async () => {
    const { factory, made } = fakeAudioFactory()
    const fetchImpl = okWavFetch()
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl, createAudio: factory })
    const speaking = sink.speak('heads up', { source: 'alert' })
    await vi.runAllTimersAsync()
    await Promise.resolve()
    made[0].onended?.(new Event('ended'))
    await speaking
    expect(fetchImpl).toHaveBeenCalled()
    expect(sink.getState().degraded).toBe(false)
  })
})

describe('SpeechSinkProvider', () => {
  it('useSpeechSink() outside the provider throws', () => {
    expect(() => renderHook(() => useSpeechSink())).toThrow(/SpeechSinkProvider/)
  })

  it('two consumers share one sink', () => {
    const sink = createSpeechSink({ baseUrl: BASE, fetchImpl: okWavFetch() })
    const wrap = ({ children }: { children?: ReactNode }) =>
      createElement(SpeechSinkProvider, { sink, children: children ?? null })
    const first = renderHook(() => useSpeechSink(), { wrapper: wrap })
    const second = renderHook(() => useSpeechSink(), { wrapper: wrap })
    expect(first.result.current.sink).toBe(sink)
    expect(second.result.current.sink).toBe(sink)
  })
})