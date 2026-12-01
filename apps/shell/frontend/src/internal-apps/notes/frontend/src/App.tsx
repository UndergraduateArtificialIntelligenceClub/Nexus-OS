import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppProps } from '@/apps/types'
import { Popover } from '@/ui'
import { defaultStorage, type KeyValueStorage } from '@/storage'
import './notes.css'

// The notes widget: many named plain-text notes, written through the storage
// seam so they survive a relaunch. Documents live under `notes/<name>` keys —
// Tauri keeps each as a file under AppData, the browser fallback keeps them in
// localStorage. The compact title header switches documents; saves are
// debounced and the footer says exactly what happened.

const PREFIX = 'notes/'
const DEFAULT_DOC = `${PREFIX}scratchpad`
const LEGACY_SINGLE_KEY = 'notes'
const LEGACY_KEY = 'nexus-notes'
const SAVE_DELAY = 500

type SaveState = 'loading' | 'saved' | 'saving' | 'error'

/** `notes/meeting` → `meeting` — names in the header never carry the prefix. */
export function docName(key: string): string {
  return key.startsWith(PREFIX) ? key.slice(PREFIX.length) : key
}

export function NotesApp(props: AppProps) {
  const [storage] = useState(defaultStorage)
  return <Notes {...props} storage={storage} />
}

export interface NotesProps extends AppProps {
  storage: KeyValueStorage
  /** Debounce for tests; the widget uses 500 ms. */
  saveDelay?: number
}

export function Notes({ size, mode, storage, saveDelay = SAVE_DELAY }: NotesProps) {
  const [docs, setDocs] = useState<string[]>([DEFAULT_DOC])
  const [active, setActive] = useState(DEFAULT_DOC)
  const [text, setText] = useState('')
  const [state, setState] = useState<SaveState>('loading')
  const latest = useRef('')
  const dirty = useRef(false)
  const timer = useRef<number | null>(null)
  const mounted = useRef(true)
  const seq = useRef(0)
  /** The document a pending debounced save belongs to. */
  const pendingDoc = useRef(DEFAULT_DOC)

  const flush = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
      if (dirty.current) void storage.write(pendingDoc.current, latest.current).catch(() => {})
      dirty.current = false
    }
  }, [storage])

  const loadDoc = useCallback(
    async (key: string) => {
      const id = ++seq.current
      // A pending save belonged to the outgoing document; flush it before the
      // switch and drop the dirty flag, so nothing typed into the old text
      // leaks into this one (the textarea is disabled while loading anyway).
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
        timer.current = null
      }
      dirty.current = false
      setState('loading')
      try {
        const saved = await storage.read(key)
        if (!mounted.current || id !== seq.current) return
        latest.current = saved ?? ''
        setText(latest.current)
        setState('saved')
      } catch {
        if (mounted.current && id === seq.current) setState('error')
      }
    },
    [storage],
  )

  // First run: list the documents; with none, adopt the single-note formats
  // from earlier versions so nobody's text is left behind.
  useEffect(() => {
    mounted.current = true
    let alive = true
    const bootstrap = async () => {
      try {
        let keys = await storage.list(PREFIX)
        if (keys.length === 0) {
          const adopted = (await storage.read(LEGACY_SINGLE_KEY)) ?? readLegacy()
          const seed = adopted ?? ''
          await storage.write(DEFAULT_DOC, seed)
          if (adopted !== null) {
            await storage.remove(LEGACY_SINGLE_KEY)
            clearLegacy()
          }
          keys = [DEFAULT_DOC]
        }
        if (!alive) return
        setDocs(keys)
        setActive((current) => (keys.includes(current) ? current : keys[0]))
        await loadDoc(keys.includes(active) ? active : keys[0])
      } catch {
        if (alive) setState('error')
      }
    }
    void bootstrap()
    return () => {
      alive = false
      mounted.current = false
      flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storage])

  const save = (key: string, value: string) => {
    const id = ++seq.current
    dirty.current = false
    storage
      .write(key, value)
      .then(() => {
        if (mounted.current && id === seq.current && !dirty.current) setState('saved')
      })
      .catch(() => {
        if (mounted.current && id === seq.current) setState('error')
      })
  }

  const change = (value: string) => {
    latest.current = value
    dirty.current = true
    pendingDoc.current = active
    setText(value)
    setState('saving')
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = null
      save(pendingDoc.current, latest.current)
    }, saveDelay)
  }

  const switchDoc = async (key: string) => {
    if (key === active) return
    flush() // a pending save must land on the document it belongs to
    setActive(key)
    await loadDoc(key)
  }

  const refreshDocs = useCallback(async () => {
    const keys = await storage.list(PREFIX)
    setDocs(keys.length ? keys : [DEFAULT_DOC])
    return keys
  }, [storage])

  const newDoc = async () => {
    flush()
    const existing = new Set(await storage.list(PREFIX))
    let key = `${PREFIX}untitled`
    for (let n = 2; existing.has(key); n++) key = `${PREFIX}untitled-${n}`
    try {
      await storage.write(key, '')
      setDocs(await refreshDocs())
      setActive(key)
      await loadDoc(key)
    } catch {
      setState('error')
    }
  }

  const deleteDoc = async () => {
    flush()
    try {
      await storage.remove(active)
      const keys = await refreshDocs()
      const next = keys[0] ?? DEFAULT_DOC
      if (!keys.length) await storage.write(DEFAULT_DOC, '')
      setDocs(keys.length ? keys : [DEFAULT_DOC])
      setActive(next)
      await loadDoc(next)
    } catch {
      setState('error')
    }
  }

  const words = text.trim() ? text.trim().split(/\s+/).length : 0
  const status =
    state === 'loading' ? 'loading…' : state === 'saving' ? 'saving…' : state === 'error' ? "couldn't save" : 'saved'

  return (
    <div className="w-notes" data-size={size} data-mode={mode === 'fullscreen' ? 'full' : undefined}>
      <header className="w-notes-head">
        <Popover
          label="notes documents"
          align="start"
          panelClassName="w-notes-docs"
          trigger={(props) => (
            <button
              type="button"
              className="w-notes-doc"
              aria-label={`current note: ${docName(active)}`}
              title="switch note"
              {...props}
            >
              <span aria-hidden="true" className="w-notes-doc-mark">
                ▾
              </span>
              {docName(active)}
            </button>
          )}
        >
          {(close) => (
            <div className="w-notes-docs-body">
              <ul className="w-notes-docs-list" aria-label="notes">
                {docs.map((key) => (
                  <li key={key}>
                    <button
                      type="button"
                      className="w-notes-docs-row"
                      data-sel={key === active || undefined}
                      onClick={() => {
                        close()
                        void switchDoc(key)
                      }}
                    >
                      {docName(key)}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="w-notes-docs-actions">
                <button
                  type="button"
                  className="w-notes-docs-action"
                  onClick={() => {
                    close()
                    void newDoc()
                  }}
                >
                  + new note
                </button>
                <button
                  type="button"
                  className="w-notes-docs-action"
                  data-danger
                  onClick={() => {
                    close()
                    void deleteDoc()
                  }}
                >
                  x delete this note
                </button>
              </div>
            </div>
          )}
        </Popover>
      </header>
      <textarea
        className="w-notes-input"
        aria-label="Notes"
        placeholder="write something…"
        value={text}
        disabled={state === 'loading'}
        onChange={(e) => change(e.target.value)}
      />
      <footer className="w-notes-foot">
        <span className="w-notes-state" data-error={state === 'error' || undefined} aria-live="polite">
          {state === 'error' && <span aria-hidden="true">x </span>}
          {status}
        </span>
        <span className="w-notes-count">
          {words} {words === 1 ? 'word' : 'words'} · {text.length} {text.length === 1 ? 'char' : 'chars'}
        </span>
      </footer>
    </div>
  )
}

function readLegacy(): string | null {
  try {
    return window.localStorage.getItem(LEGACY_KEY)
  } catch {
    return null
  }
}

function clearLegacy() {
  try {
    window.localStorage.removeItem(LEGACY_KEY)
  } catch {
    /* storage unavailable; the note is already safe */
  }
}
