// SpeechSink (#36): one place that speaks run replies and later M3 alerts.
// Fetches /api/v1/voice/tts, plays the audio, and never fails the run on TTS errors.

import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react'

export type SpeakSource = 'run' | 'alert'
export type SinkPhase = 'idle' | 'loading' | 'playing'

export interface SinkState {
  phase: SinkPhase
  degraded: boolean
  muted: boolean
}

export interface SpeakOptions {
  source?: SpeakSource
  voice?: string
}

export interface SpeechSink {
  speak(text: string, opts?: SpeakOptions): Promise<void>
  stop(): void
  readonly muted: boolean
  setMuted(muted: boolean): void
  getState(): SinkState
  subscribe(listener: () => void): () => void
}

export type AudioLike = {
  src: string
  play: () => Promise<void>
  pause: () => void
  onended: ((ev?: Event) => unknown) | null
  onerror: ((ev?: Event | string) => unknown) | null
  currentTime: number
}

export interface SpeechSinkOptions {
  baseUrl?: string
  timeoutMs?: number
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
  fetchImpl?: typeof fetch
  createAudio?: () => AudioLike
}

const STORAGE_KEY = 'nexus-voice-v1'
const DEFAULT_TIMEOUT_MS = 8000

interface Active {
  id: number
  controller: AbortController
  audio: AudioLike | null
  objectUrl: string | null
  resolve: () => void
}

function loadMuted(storage: SpeechSinkOptions['storage']): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as { muted?: unknown }
    return parsed?.muted === true
  } catch {
    return false
  }
}

function saveMuted(storage: SpeechSinkOptions['storage'], muted: boolean) {
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ muted }))
  } catch {
    /* storage unavailable */
  }
}

export function createSpeechSink(options: SpeechSinkOptions = {}): SpeechSink {
  const baseUrl = (options.baseUrl ?? 'http://127.0.0.1:8000').replace(/\/$/, '')
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const storage =
    options.storage === undefined
      ? typeof localStorage !== 'undefined'
        ? localStorage
        : null
      : options.storage
  const doFetch = options.fetchImpl ?? fetch.bind(globalThis)
  const createAudio = options.createAudio ?? (() => new Audio() as AudioLike)

  let muted = loadMuted(storage)
  let phase: SinkPhase = 'idle'
  let degraded = false
  let active: Active | null = null
  let nextId = 1
  const listeners = new Set<() => void>()
  let snapshot: SinkState = { phase, degraded, muted }

  const syncSnapshot = () => {
    if (snapshot.phase === phase && snapshot.degraded === degraded && snapshot.muted === muted) return
    snapshot = { phase, degraded, muted }
  }

  const notify = () => {
    syncSnapshot()
    listeners.forEach((l) => l())
  }

  const setPhase = (next: SinkPhase) => {
    if (phase === next) return
    phase = next
    notify()
  }

  const setDegraded = (value: boolean) => {
    if (degraded === value) return
    degraded = value
    notify()
  }

  const cleanup = (entry: Active) => {
    if (active?.id === entry.id) active = null
    try {
      entry.controller.abort()
    } catch {
      /* ignore */
    }
    if (entry.audio) {
      entry.audio.onended = null
      entry.audio.onerror = null
      try {
        entry.audio.pause()
      } catch {
        /* ignore */
      }
      entry.audio.src = ''
    }
    if (entry.objectUrl) {
      try {
        URL.revokeObjectURL(entry.objectUrl)
      } catch {
        /* ignore */
      }
      entry.objectUrl = null
    }
  }

  const finish = (entry: Active, nextPhase: SinkPhase = 'idle') => {
    const wasActive = active?.id === entry.id
    cleanup(entry)
    if (wasActive) setPhase(nextPhase)
    entry.resolve()
  }

  const stop = () => {
    const entry = active
    if (!entry) return
    finish(entry, 'idle')
  }

  const speak = (text: string, opts: SpeakOptions = {}): Promise<void> => {
    const trimmed = text.trim()
    if (!trimmed || muted) {
      return Promise.resolve()
    }

    if (active) finish(active, 'idle')

    const id = nextId++
    const controller = new AbortController()
    let resolve!: () => void
    const done = new Promise<void>((r) => {
      resolve = r
    })
    const entry: Active = { id, controller, audio: null, objectUrl: null, resolve }
    active = entry
    setPhase('loading')

    void (async () => {
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await doFetch(`${baseUrl}/api/v1/voice/tts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: trimmed, ...(opts.voice ? { voice: opts.voice } : {}) }),
          signal: controller.signal,
        })
        clearTimeout(timer)
        if (active?.id !== id) {
          finish(entry, 'idle')
          return
        }
        if (!response.ok) {
          setDegraded(true)
          finish(entry, 'idle')
          return
        }
        const buffer = await response.arrayBuffer()
        if (active?.id !== id) {
          finish(entry, 'idle')
          return
        }
        if (!buffer.byteLength) {
          setDegraded(true)
          finish(entry, 'idle')
          return
        }
        const type = response.headers.get('content-type') || 'audio/wav'
        const objectUrl = URL.createObjectURL(new Blob([buffer], { type }))
        entry.objectUrl = objectUrl
        const audio = createAudio()
        entry.audio = audio
        audio.src = objectUrl
        audio.onended = () => {
          setDegraded(false)
          finish(entry, 'idle')
        }
        audio.onerror = () => {
          setDegraded(true)
          finish(entry, 'idle')
        }
        setPhase('playing')
        try {
          await audio.play()
        } catch {
          setDegraded(true)
          finish(entry, 'idle')
        }
      } catch {
        clearTimeout(timer)
        if (active?.id === id) {
          setDegraded(true)
          finish(entry, 'idle')
        } else {
          finish(entry, 'idle')
        }
      }
    })()

    return done
  }

  const setMuted = (value: boolean) => {
    if (muted === value) return
    muted = value
    saveMuted(storage, muted)
    if (muted) stop()
    notify()
  }

  return {
    speak,
    stop,
    get muted() {
      return muted
    },
    setMuted,
    getState: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

const SpeechSinkContext = createContext<SpeechSink | null>(null)

export function SpeechSinkProvider({
  children,
  sink,
}: {
  children: ReactNode
  sink?: SpeechSink
}) {
  const value = useMemo(() => sink ?? createSpeechSink(), [sink])
  return <SpeechSinkContext.Provider value={value}>{children}</SpeechSinkContext.Provider>
}

export function useSpeechSink() {
  const sink = useContext(SpeechSinkContext)
  if (!sink) throw new Error('useSpeechSink must be used inside <SpeechSinkProvider>')
  const state = useSyncExternalStore(sink.subscribe, sink.getState)
  return { sink, state }
}
