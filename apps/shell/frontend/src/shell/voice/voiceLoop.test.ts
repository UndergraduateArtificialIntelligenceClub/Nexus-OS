// Voice loop (#37): real voiceStore + agentStore + engineClient + speechSink, wired the way
// Desktop wires them (run via startRun, reply via the run.response event); mocked STT, engine, TTS.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentStore, type AgentRun, type AgentStatus } from '../agent/agentStore'
import { createEngineClient } from '../agent/engineClient'
import { FakeSpeechRecognition, installFakeSpeechRecognition } from './fakeSpeechRecognition'
import { createSpeechSink, type AudioLike } from './speechSink'
import { createVoiceStore } from './voiceStore'

const SESSION = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const BASE = 'http://engine.test'

interface BenchPhrase {
  id: string
  text: string
  reply: string
}

/** Subset of scripts/voice-bench/phrases.json (avoid node:fs in the shell tsconfig). */
const PHRASES: BenchPhrase[] = [
  { id: 'p01', text: 'open the browser', reply: 'Opening the browser.' },
  { id: 'p02', text: 'close the clock', reply: 'Closed the clock.' },
  { id: 'p03', text: 'minimize the notes app', reply: 'Notes is minimized.' },
]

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

class FakeAudio implements AudioLike {
  src = ''
  currentTime = 0
  onended: AudioLike['onended'] = null
  onerror: AudioLike['onerror'] = null
  play = vi.fn(async () => {})
  pause = vi.fn()
}

function fakeAudioFactory() {
  const made: FakeAudio[] = []
  return {
    factory: () => {
      const audio = new FakeAudio()
      made.push(audio)
      return audio
    },
    made,
  }
}

interface HarnessOptions {
  ttsStatus?: number
  engineDown?: boolean
  muted?: boolean
}

function createHarness(options: HarnessOptions = {}) {
  FakeSocket.instances = []
  let runSeq = 0
  let lastRunId: string | null = null
  const { factory, made } = fakeAudioFactory()

  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.includes('/voice/tts')) {
      if (options.ttsStatus === 503) return new Response('', { status: 503 })
      return new Response(new Uint8Array([1, 2, 3, 4]).buffer, {
        status: 200,
        headers: { 'content-type': 'audio/wav' },
      })
    }
    if (u.includes('/agent/runs')) {
      if (options.engineDown) {
        return new Response(JSON.stringify({ error: { code: 'DOWN', message: 'no engine', details: {} } }), { status: 503 })
      }
      lastRunId = `r-${++runSeq}`
      return new Response(JSON.stringify({ run_id: lastRunId, session_id: SESSION, status: 'received' }), { status: 202 })
    }
    throw new Error(`unexpected fetch ${u}`)
  })

  const storage = options.muted
    ? { getItem: () => JSON.stringify({ muted: true }), setItem: vi.fn() }
    : { getItem: () => null, setItem: vi.fn() }

  const fetchAsGlobal = fetchImpl as unknown as typeof fetch
  const sink = createSpeechSink({ baseUrl: BASE, fetchImpl: fetchAsGlobal, createAudio: factory, storage })
  const engine = createEngineClient({
    baseUrl: BASE,
    sessionId: SESSION,
    fetchImpl: fetchAsGlobal,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    onEvent(event) {
      if (event.type === 'run.response') agent.say(event.data.speech)
      else if (event.type === 'run.error') agent.say({ text: event.data.error.message, error: true })
    },
  })
  engine.connect()
  FakeSocket.instances[0].open()
  const run: AgentRun = (text, _agent, source) => engine.startRun(text, source).then(() => undefined)
  const agent = createAgentStore(run, { sink })

  const voice = createVoiceStore({
    submit: (text) => agent.ask(text, 'voice'),
    onTranscript: vi.fn(),
    onListeningChange: (listening) => (listening ? agent.listen() : agent.stopListening()),
    beforeListen: () => sink.stop(),
  })

  const statusLog: AgentStatus[] = []
  const recordStatus = () => {
    const s = agent.getState().status
    if (statusLog.at(-1) !== s) statusLog.push(s)
  }
  agent.subscribe(recordStatus)
  recordStatus()

  return {
    voice,
    agent,
    sink,
    fetchImpl,
    lastRunId: () => lastRunId,
    made,
    statusLog,
  }
}

async function respondRun(h: ReturnType<typeof createHarness>, speech: string) {
  for (let i = 0; i < 50 && !h.lastRunId(); i++) await Promise.resolve()
  const id = h.lastRunId()
  expect(id).not.toBeNull()
  FakeSocket.instances[0].receive({
    type: 'run.response',
    session_id: SESSION,
    run_id: id!,
    ts: 't',
    data: { speech, widgets: [] },
  })
}

async function flushSinkLoading(sink: ReturnType<typeof createSpeechSink>) {
  for (let i = 0; i < 30 && sink.getState().phase === 'loading'; i++) await Promise.resolve()
}

async function settleSpeaking(h: ReturnType<typeof createHarness>) {
  const { sink, made } = h
  await flushSinkLoading(sink)
  const audio = made.at(-1)
  if (audio) audio.onended?.(new Event('ended'))
  await vi.advanceTimersByTimeAsync(600)
  await Promise.resolve()
}

async function runPhrase(h: ReturnType<typeof createHarness>, phrase: BenchPhrase) {
  h.voice.start()
  FakeSpeechRecognition.last.say(phrase.text)
  expect(h.voice.getState().phase).toBe('preview')

  const submit = h.voice.submit(phrase.text)
  expect(h.agent.getState().status).toBe('thinking')

  await respondRun(h, phrase.reply)
  await expect(submit).resolves.toBe(true)
  expect(h.agent.getState().reply).toBe(phrase.reply)
  await settleSpeaking(h)
}

function ttsBodies(fetchImpl: ReturnType<typeof vi.fn>) {
  return fetchImpl.mock.calls
    .filter(([url]) => String(url).includes('/voice/tts'))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).text as string)
}

/** STT `onend` can briefly flip listening → idle before preview submit → thinking. */
function assertStatusOrder(log: AgentStatus[], expected: AgentStatus[]) {
  let i = 0
  for (const s of log) {
    if (s === expected[i]) i++
  }
  expect(i).toBe(expected.length)
}

let uninstallStt: () => void

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  FakeSpeechRecognition.reset()
  uninstallStt = installFakeSpeechRecognition()
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:fake-wav'),
    revokeObjectURL: vi.fn(),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  uninstallStt()
})

describe('voice loop happy path', () => {
  it.each(PHRASES.slice(0, 3))('$id: $text → reply spoken via sink', async (phrase) => {
    const h = createHarness()
    await runPhrase(h, phrase)

    assertStatusOrder(h.statusLog, ['listening', 'thinking', 'speaking', 'idle'])
    expect(ttsBodies(h.fetchImpl)).toEqual([phrase.reply])
    const [, init] = h.fetchImpl.mock.calls.find(([url]) => String(url).includes('/agent/runs')) as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toMatchObject({ text: phrase.text, source: 'voice' })
  })
})

describe('voice loop integration (agent subscribe)', () => {
  it('tracks status transitions across listen, run, and TTS', async () => {
    const phrase = PHRASES[0]
    const h = createHarness()
    await runPhrase(h, phrase)
    expect(h.statusLog.at(-1)).toBe('idle')
    expect(h.agent.getState().reply).toBe(phrase.reply)
  })
})

describe('voice loop degraded', () => {
  it('TTS 503 still ends idle, ask true, reply in bubble', async () => {
    const phrase = PHRASES[0]
    const h = createHarness({ ttsStatus: 503 })
    await runPhrase(h, phrase)
    expect(h.sink.getState().degraded).toBe(true)
    expect(h.agent.getState().status).toBe('idle')
    expect(h.agent.getState().reply).toBe(phrase.reply)
  })
})

describe('voice loop muted', () => {
  it('skips TTS but still passes through speaking then idle', async () => {
    const phrase = PHRASES[1]
    const h = createHarness({ muted: true })
    h.voice.start()
    FakeSpeechRecognition.last.say(phrase.text)
    const submit = h.voice.submit(phrase.text)
    await respondRun(h, phrase.reply)
    await expect(submit).resolves.toBe(true)
    expect(h.fetchImpl.mock.calls.some(([url]) => String(url).includes('/voice/tts'))).toBe(false)
    expect(h.agent.getState().status).toBe('speaking')
    await vi.advanceTimersByTimeAsync(600)
    expect(h.agent.getState().status).toBe('idle')
    expect(h.statusLog).toContain('speaking')
  })
})

describe('voice loop barge-in', () => {
  it('voice.start() while speaking calls sink.stop()', async () => {
    const phrase = PHRASES[0]
    const h = createHarness()
    const stopSpy = vi.spyOn(h.sink, 'stop')

    h.voice.start()
    FakeSpeechRecognition.last.say(phrase.text)
    const submit = h.voice.submit(phrase.text)
    await respondRun(h, phrase.reply)
    await expect(submit).resolves.toBe(true)
    await flushSinkLoading(h.sink)
    expect(h.agent.getState().status).toBe('speaking')

    stopSpy.mockClear()
    h.voice.start()
    expect(stopSpy).toHaveBeenCalled()
    expect(h.made[0].pause).toHaveBeenCalled()
    expect(h.agent.getState().status).toBe('listening')
  })
})

describe('voice loop engine down', () => {
  it('startRun fails → ask false, engine-unreachable, no TTS', async () => {
    const phrase = PHRASES[0]
    const h = createHarness({ engineDown: true })

    h.voice.start()
    FakeSpeechRecognition.last.say(phrase.text)
    await expect(h.voice.submit(phrase.text)).resolves.toBe(false)

    expect(h.voice.getState()).toMatchObject({
      phase: 'error',
      error: 'engine-unreachable',
      transcript: phrase.text,
    })
    expect(h.fetchImpl.mock.calls.some(([url]) => String(url).includes('/voice/tts'))).toBe(false)
    expect(h.agent.getState().replyError).toBe(true)
  })
})