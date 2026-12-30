import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AppMode, AppProps } from '@/apps/types'
import { sizeDims } from '@/wm/layout'
import { EmptyState, MediaStates } from '@/ui'
import { FILE_GLYPH, classifyFile, formatBytes, formatWhen } from './fileTypes'
import { defaultFileSource, type FileEntry, type FileRoot, type FileSource } from './source'
import { FileViewer } from './viewers'
import { putMedia, showInWidget, type AnyMediaPayload } from '@/apps/mediaInbox'
import { getSharedSpaces, subscribeSharedSpaces } from '@/shell/sharedSpaces'
import { settleOpenInFiles, subscribeOpenInFiles } from '@/apps/filesLink'
import { DesktopContext } from '@/wm/desktopStore'
import type { ArticleBlock } from '@/types/agentEvents'
import './files.css'

// The files widget: real directories (the home folder and the engine's
// artifact root inside Tauri, bundled fixture trees in the browser), navigable
// with a breadcrumb bar that can jump between roots, sorted folders first, and
// previewed by type. The 1x1 layout keeps the list and swaps in the viewer on
// selection; larger layouts show both panes.

export function FilesApp(props: AppProps) {
  const [source] = useState(defaultFileSource)
  return <Files {...props} source={source} />
}

export interface FilesProps extends AppProps {
  source: FileSource
}

type Phase = 'loading' | 'ready' | 'error'

function toArticleBlocks(text: string, isMarkdown: boolean): ArticleBlock[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (!isMarkdown) return [{ kind: 'paragraph', text }]

  const blocks: ArticleBlock[] = []
  let para: string[] = []
  let list: string[] = []

  const flushPara = () => {
    if (para.length) {
      blocks.push({ kind: 'paragraph', text: para.join(' ') })
      para = []
    }
  }
  const flushList = () => {
    if (list.length) {
      blocks.push({ kind: 'list', items: list })
      list = []
    }
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) {
      flushPara()
      flushList()
      continue
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line)
    if (heading) {
      flushPara()
      flushList()
      blocks.push({
        kind: 'heading',
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2].trim(),
      })
      continue
    }
    const item = /^(?:[-*+]\s+|\d+\.\s+)(.+)$/.exec(line)
    if (item) {
      flushPara()
      list.push(item[1].trim())
      continue
    }
    flushList()
    para.push(line)
  }
  flushPara()
  flushList()
  return blocks.length ? blocks : [{ kind: 'paragraph', text }]
}

export function Files({ size, mode, source }: FilesProps) {
  const spaces = useSyncExternalStore(subscribeSharedSpaces, getSharedSpaces)
  // Memoized: roots() may build fresh objects per call, and the home effect
  // keys on the active root's identity. Re-runs when shared spaces change.
  const roots = useMemo(() => source.roots(), [source, spaces])
  const [rootId, setRootId] = useState(roots[0]?.id)
  const [stack, setStack] = useState<string[]>([])
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [selected, setSelected] = useState<FileEntry | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [homeAttempt, setHomeAttempt] = useState(0)
  // Set while a roster artifact link (#60) is driving root/stack so the
  // "start at home" effect does not reset the breadcrumb beneath it.
  const linkTarget = useRef<string | null>(null)

  const root = roots.find((r) => r.id === rootId) ?? roots[0]
  const current = stack[stack.length - 1]
  const { w, h } = sizeDims(size)
  const compact = w === 1 && h === 1 && mode !== 'fullscreen'

  // Start at the root's home. A failed lookup leaves the stack empty and
  // shows the error. Switching roots re-runs this from scratch.
  useEffect(() => {
    if (!root || linkTarget.current !== null) return
    let alive = true
    setPhase('loading')
    setError('')
    root
      .home()
      .then((home) => {
        if (alive) setStack([home])
      })
      .catch((e) => {
        if (!alive) return
        setError(messageOf(e))
        setPhase('error')
      })
    return () => {
      alive = false
    }
  }, [root, homeAttempt])

  // Once the link's root/stack has committed (and the home effect above has
  // deferred to it), release the guard so normal navigation works again.
  useEffect(() => {
    linkTarget.current = null
  }, [root, stack])

  // Read the current folder whenever it changes (or a retry is asked for).
  useEffect(() => {
    if (!current) return
    let alive = true
    setPhase('loading')
    setError('')
    source
      .readDir(current)
      .then((list) => {
        if (!alive) return
        setEntries(sortEntries(list))
        setPhase('ready')
      })
      .catch((e) => {
        if (!alive) return
        setError(messageOf(e))
        setPhase('error')
      })
    return () => {
      alive = false
    }
  }, [source, current, attempt])

  // A roster artifact link (#60): find the root that owns this path, walk to its
  // folder and select the file so the deliverable is one click away.
  useEffect(() => {
    let alive = true
    const unsubscribe = subscribeOpenInFiles((path) => {
      void (async () => {
        // The deepest root that holds the path wins. Home usually contains the
        // artifact folder too, but that folder is hidden, and only its own
        // root's home() grants the desktop app access to read it.
        const owners: { candidate: FileRoot; home: string; base: string }[] = []
        for (const candidate of roots) {
          try {
            const home = await candidate.home()
            const base = home.replace(/[\\/]+$/, '')
            if (path === base || path.startsWith(base + '/') || path.startsWith(base + '\\')) {
              owners.push({ candidate, home, base })
            }
          } catch {
            // This root is unavailable; another may still hold the file.
          }
        }
        owners.sort((a, b) => b.base.length - a.base.length)
        for (const { candidate, home, base } of owners.slice(0, 1)) {
          const sep = path.includes('\\') ? '\\' : '/'
          const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
          const name = cut >= 0 ? path.slice(cut + 1) : path
          const parent = cut >= 0 ? path.slice(0, cut) : home
          const crumbStack = [home]
          if (parent && (parent === base || parent.startsWith(base + sep))) {
            const rel = parent.slice(base.length).split(/[\\/]/).filter(Boolean)
            for (const part of rel) crumbStack.push(crumbStack[crumbStack.length - 1] + sep + part)
          }
          if (!alive) return
          linkTarget.current = path
          setRootId(candidate.id)
          setStack(crumbStack)
          try {
            const list = await source.readDir(parent || home)
            if (!alive) return
            setEntries(sortEntries(list))
            setSelected(list.find((entry) => entry.path === path || entry.name === name) ?? null)
            setError('')
            setPhase('ready')
          } catch {
            if (!alive) return
            setSelected(null)
            setError(messageOf(new Error(`no file at ${path}.`)))
            setPhase('error')
          }
          settleOpenInFiles(path)
          return
        }
        if (alive) settleOpenInFiles(path)
      })()
    })
    return () => {
      alive = false
      unsubscribe()
    }
  }, [roots, source])

  const switchRoot = (id: string) => {
    if (id === rootId) return
    setRootId(id)
    setSelected(null)
    setEntries([])
    setStack([])
    setPhase('loading')
  }

  const go = (index: number) => {
    if (index === stack.length - 1) return
    setStack((s) => s.slice(0, index + 1))
    setSelected(null)
    setEntries([])
    setPhase('loading')
  }

  const up = () => {
    if (stack.length <= 1) return
    setStack((s) => s.slice(0, -1))
    setSelected(null)
    setEntries([])
    setPhase('loading')
  }

  const desktop = useContext(DesktopContext)

  const openInWidget = (appId: 'reader' | 'video', payload: AnyMediaPayload, fallbackEntry?: FileEntry) => {
    if (!desktop) {
      putMedia(payload)
      if (fallbackEntry) setSelected(fallbackEntry)
      return
    }

    const wasFull = desktop.find('files')?.mode === 'fullscreen'
    let reply = showInWidget(payload, desktop)
    if (reply.startsWith('no room')) {
      const state = desktop.getState()
      const candidates = [...state.instances]
        .reverse()
        .filter((it) => !it.exiting && it.mode !== 'minimized' && it.appId !== 'files' && it.appId !== appId)
        .sort((a, b) => (a.id === state.focusedId ? 1 : b.id === state.focusedId ? -1 : 0))
      for (const candidate of candidates) {
        desktop.minimize(candidate.appId)
        reply = showInWidget(payload, desktop)
        if (!reply.startsWith('no room')) break
      }
    }
    if (wasFull && !reply.startsWith('no room')) {
      desktop.fullscreen(appId)
    }
    setSelected(null)
  }

  const enter = async (entry: FileEntry) => {
    if (entry.isDir) {
      setStack((s) => [...s, entry.path])
      setSelected(null)
      setEntries([])
      setPhase('loading')
      return
    }

    const category = classifyFile(entry.name)

    // Images open in the reader widget via assetUrl.
    if (category === 'image') {
      openInWidget('reader', {
        kind: 'image',
        src: source.assetUrl(entry.path),
        alt: entry.name,
        source: entry.name,
      })
      return
    }

    // Videos and audio open in the video widget via assetUrl.
    if (category === 'video' || category === 'audio') {
      openInWidget('video', {
        kind: 'video',
        src: source.assetUrl(entry.path),
        poster: undefined,
        source: entry.name,
      })
      return
    }

    // Text-based documents open in the reader widget.
    if (['markdown', 'text', 'code', 'csv', 'json', 'xml'].includes(category)) {
      try {
        const text = await source.readText(entry.path)
        openInWidget('reader', {
          kind: 'article',
          title: entry.name,
          blocks: toArticleBlocks(text, category === 'markdown'),
          evidenceRefs: [entry.path],
        })
      } catch {
        setSelected(entry)
      }
      return
    }

    // PDF and Office documents open in the reader/document widget on the desk.
    if (['pdf', 'docx', 'excel', 'pptx'].includes(category)) {
      openInWidget(
        'reader',
        {
          kind: 'document',
          title: entry.name,
          src: source.assetUrl(entry.path),
          path: entry.path,
          docType: category,
          canOpen: source.canOpen,
        },
        entry,
      )
      return
    }

    // Everything else (archives, unknown) falls back to metadata / system opener.
    setSelected(entry)
    if (source.canOpen) {
      void source.openPath(entry.path)
    }
  }

  const retry = () => {
    if (stack.length === 0) setHomeAttempt((n) => n + 1)
    else setAttempt((n) => n + 1)
  }

  const crumbs = (
    <Crumbs
      stack={stack}
      roots={roots}
      rootId={root?.id}
      fixture={source.kind === 'fixture'}
      onRoot={switchRoot}
      onGo={go}
      onUp={up}
    />
  )

  if (compact) {
    return (
      <div className="w-files" data-view="tiny">
        {selected ? (
          <>
            <div className="w-files-crumbs">
              <button type="button" className="w-files-up" onClick={() => setSelected(null)}>
                ‹ files
              </button>
              <span className="w-files-path">{selected.name}</span>
            </div>
            <FileViewer file={selected} source={source} mode={mode} />
          </>
        ) : (
          <>
            {crumbs}
            <FolderBody
              phase={phase}
              error={error}
              entries={entries}
              selected={null}
              onEnter={enter}
              onRetry={retry}
              showMeta={false}
              showDates={false}
            />
          </>
        )}
      </div>
    )
  }

  return (
    <div className="w-files" data-view={mode === 'fullscreen' ? 'full' : 'split'}>
      {crumbs}
      <div className="w-files-body">
        <div className="w-files-pane">
          <FolderBody
            phase={phase}
            error={error}
            entries={entries}
            selected={selected}
            onEnter={enter}
            onRetry={retry}
            showMeta
            showDates={mode === 'fullscreen'}
          />
        </div>
        {selected && <FileViewer file={selected} source={source} mode={mode} />}
      </div>
    </div>
  )
}

function FolderBody({
  phase,
  error,
  entries,
  selected,
  onEnter,
  onRetry,
  showMeta,
  showDates,
}: {
  phase: Phase
  error: string
  entries: FileEntry[]
  selected: FileEntry | null
  onEnter: (entry: FileEntry) => void
  onRetry: () => void
  showMeta: boolean
  showDates: boolean
}) {
  if (phase === 'loading') return <MediaStates state="loading" className="w-files-state" />
  if (phase === 'error') {
    return <MediaStates state="error" message={error} onRetry={onRetry} className="w-files-state" />
  }
  if (entries.length === 0) return <EmptyState hint="this folder is empty." className="w-files-empty" />

  return (
    <ul className="w-files-list" aria-label="files">
      {entries.map((entry) => {
        const category = classifyFile(entry.name, entry.isDir)
        return (
          <li key={entry.path}>
            <button
              type="button"
              className="w-files-row"
              data-sel={selected?.path === entry.path || undefined}
              onClick={() => onEnter(entry)}
            >
              <span className="w-files-mark" aria-hidden="true">
                {FILE_GLYPH[category]}
              </span>
              <span className="w-files-name">{entry.name}</span>
              {showMeta && !entry.isDir && (
                <span className="w-files-when">
                  {formatBytes(entry.size)}
                  {showDates ? ` · ${formatWhen(entry.modified)}` : ''}
                </span>
              )}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function Crumbs({
  stack,
  roots,
  rootId,
  fixture,
  onRoot,
  onGo,
  onUp,
}: {
  stack: string[]
  roots: readonly FileRoot[]
  rootId: string | undefined
  fixture: boolean
  onRoot: (id: string) => void
  onGo: (index: number) => void
  onUp: () => void
}) {
  const active = roots.find((r) => r.id === rootId) ?? roots[0]
  const rootLabel = active?.label ?? ''
  return (
    <nav className="w-files-crumbs" aria-label="folder">
      {roots.length > 1 && (
        <span className="w-files-roots" role="group" aria-label="locations">
          {roots.map((r) => (
            <button
              key={r.id}
              type="button"
              className="w-files-root"
              aria-pressed={r.id === active?.id || undefined}
              title={r.label}
              onClick={() => onRoot(r.id)}
            >
              {r.label}
            </button>
          ))}
        </span>
      )}
      {stack.length > 1 && (
        <button type="button" className="w-files-up" onClick={onUp}>
          ‹ up
        </button>
      )}
      <div className="w-files-path">
        {stack.length === 0 ? (
          <span className="w-files-crumb">{rootLabel}</span>
        ) : (
          stack.map((path, i) => (
            <span key={path} className="w-files-crumb-wrap">
              {i > 0 && (
                <span className="w-files-sep" aria-hidden="true">
                  /
                </span>
              )}
              <button
                type="button"
                className="w-files-crumb"
                aria-current={i === stack.length - 1 ? 'location' : undefined}
                onClick={() => onGo(i)}
              >
                {i === 0 ? rootLabel : lastSegment(path)}
              </button>
            </span>
          ))
        )}
      </div>
      {fixture && <span className="w-files-source">fixture</span>}
    </nav>
  )
}

function sortEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  })
}

function lastSegment(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "couldn't read that folder."
}
