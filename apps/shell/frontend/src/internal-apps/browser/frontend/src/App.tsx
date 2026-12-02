import { SearchHit } from '@/internal-apps/search-results/SearchHit'
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { presentInWidget, showInWidget } from '@/apps/mediaInbox'
import type { AppProps } from '@/apps/types'
import { ArticleReader, Button, IconButton, Label, MediaStates, MediaSurface, Panel, SearchField, Text, VideoPlayer, useDesktopCommands } from '@/ui'
import { resolveEmbedUrl } from '@/ui/media/VideoPlayer'
import { useDesktop } from '@/wm/desktopStore'
import { sizeDims } from '@/wm/layout'
import { agentSearch } from './agentSearch'
import { retrievalSource } from './retrievalSource'
import { fixtureSource, type BrowserSource, type ReadPayload, type SearchPayload } from './source'
import './browser.css'

const browserSource =
  import.meta.env.MODE === 'test' || import.meta.env.VITE_BROWSER_RETRIEVAL === '0'
    ? fixtureSource
    : retrievalSource

type Hit = SearchPayload['results'][number]

interface OpenReader {
  id: number
  hit: Hit
  content?: ReadPayload
  error?: string
  reply?: string
}

interface SearchSession {
  query: string
  agent: boolean
}

interface AgentOrigin {
  pendingSearch?: { query: string; page?: SearchPayload }
  consumeSearch?: () => { query: string; page?: SearchPayload } | undefined
}

type WorkspaceProps = AgentOrigin & {
  source: BrowserSource
  size?: AppProps['size']
  mode?: AppProps['mode']
}

export function BrowserApp({ size, mode, pendingSearch, consumeSearch }: AppProps & AgentOrigin) {
  return (
    <BrowserWorkspace
      source={browserSource}
      size={size}
      mode={mode}
      pendingSearch={pendingSearch}
      consumeSearch={consumeSearch}
    />
  )
}

export function BrowserWorkspace({
  source,
  size = '2x2',
  mode = 'widget',
  pendingSearch,
  consumeSearch,
}: WorkspaceProps) {
  const commands = useDesktopCommands()
  const { store: desktop } = useDesktop()
  const [query, setQuery] = useState('')
  const [session, setSession] = useState<SearchSession | null>(null)
  const [hits, setHits] = useState<Hit[]>([])
  const [cursor, setCursor] = useState<string>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [readers, setReaders] = useState<OpenReader[]>([])
  const [routedLabel, setRoutedLabel] = useState('')
  const sequence = useRef(0)
  const readerId = useRef(0)
  const resultsList = useRef<HTMLOListElement>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  async function presentBestResult(term: string, items: Hit[]) {
    if (!items.length || source === fixtureSource) return
    const q = term.toLowerCase()
    const wantsVideo = /\b(video|youtube|yt|watch|clip|tutorial|trailer)\b/.test(q)
    const wantsImage = /\b(image|images|photo|photos|picture|wallpaper|diagram|logo|png|jpg)\b/.test(q)
    const wantsReport = /\b(report|summary|compare|comparison|research|analysis|overview)\b/.test(q)

    const videoHit = items.find((h) => resolveEmbedUrl(h.url) || /\.(?:mp4|webm|mov)(?:$|[?#])/i.test(h.url))
    if (videoHit && (wantsVideo || resolveEmbedUrl(videoHit.url))) {
      const embedUrl = resolveEmbedUrl(videoHit.url) ?? undefined
      presentInWidget(
        { kind: 'video', src: videoHit.url, embedUrl, title: videoHit.title, source: videoHit.source },
        desktop,
        'browser',
      )
      if (mounted.current) setRoutedLabel(`playing "${videoHit.title}" in video widget`)
      return
    }

    const imageHit = items.find((h) => /\.(?:png|jpe?g|gif|webp|svg)(?:$|[?#])/i.test(h.url))
    if (imageHit && wantsImage) {
      presentInWidget(
        { kind: 'image', src: imageHit.url, alt: imageHit.title, source: imageHit.source },
        desktop,
        'browser',
      )
      if (mounted.current) setRoutedLabel(`showing "${imageHit.title}" in reader widget`)
      return
    }

    if (wantsReport) {
      presentInWidget(
        {
          kind: 'article',
          title: `Report: ${term}`,
          blocks: [
            { kind: 'heading', level: 1, text: term },
            ...items.slice(0, 5).flatMap((hit) => [
              { kind: 'heading' as const, level: 2 as const, text: `${hit.title} (${hit.source})` },
              { kind: 'paragraph' as const, text: hit.snippet || hit.url },
            ]),
          ],
          evidenceRefs: items.slice(0, 5).map((h) => h.url),
        },
        desktop,
        'browser',
      )
      if (mounted.current) setRoutedLabel('synthesized report opened in reader widget')
      return
    }

    // Default smart presentation for agent-initiated searches: open top readable article in Reader.
    const first = items[0]
    try {
      const opened = await source.open(first.url)
      if (!mounted.current) return
      if (opened.kind === 'article' || opened.kind === 'video' || opened.kind === 'image') {
        presentInWidget(opened, desktop, 'browser')
        setRoutedLabel(`opened "${first.title}" in ${opened.kind === 'video' ? 'video' : 'reader'} widget`)
      }
    } catch {
      // Top link couldn't be extracted; the Browser result list remains usable.
    }
  }

  async function load(term: string, next?: string, agent = false, received?: SearchPayload) {
    const version = ++sequence.current
    const isCurrent = () => mounted.current && sequence.current === version

    setBusy(true)
    setError('')

    if (!next) {
      setSession({ query: term, agent })
      setHits([])
      setCursor(undefined)
      setNotice('')
      setRoutedLabel('')
    }

    try {
      const page = received ?? (
        agent && !next && source === retrievalSource
          ? await agentSearch(term, isCurrent)
          : await source.search(term, undefined, next))

      if (!isCurrent()) return

      const previousCount = next ? hits.length : 0
      setHits(previous => {
        const items = next ? [...previous] : []
        const seen = new Set(items.map(item => item.url))

        for (const hit of page.results) {
          if (seen.has(hit.url)) continue
          items.push(hit)
          seen.add(hit.url)
        }

        return items
      })
      setCursor(page.cursor)
      setNotice(page.notice ?? '')

      if (!next && page.results.length > 0 && source === retrievalSource) {
        void presentBestResult(term, page.results)
      }

      if (next) {
        requestAnimationFrame(() => {
          if (isCurrent()) {
            resultsList.current?.children[previousCount]?.scrollIntoView?.({ block: 'start' })
          }
        })
      }
    } catch (cause) {
      if (isCurrent()) {
        setError(cause instanceof Error ? cause.message : 'Search failed.')
      }
    } finally {
      if (isCurrent()) setBusy(false)
    }
  }

  useEffect(() => {
    const request = pendingSearch && consumeSearch?.()
    if (request) {
      setQuery(request.query)
      void load(request.query, undefined, true, request.page)
    }
  }, [pendingSearch, consumeSearch])

  function submit(event: FormEvent) {
    event.preventDefault()
    const term = query.trim()
    if (term) void load(term)
  }

  function closeResults() {
    sequence.current++
    setSession(null)
    setBusy(false)
  }

  function updateReader(id: number, patch: Partial<Pick<OpenReader, 'content' | 'error' | 'reply'>>) {
    setReaders(previous =>
      previous.map(reader => (reader.id === id ? { ...reader, ...patch } : reader)),
    )
  }

  async function read(hit: Hit) {
    const id = ++readerId.current
    setReaders(previous => [{ id, hit }, ...previous])

    try {
      const content = await source.open(hit.url)
      if (mounted.current) updateReader(id, { content })
    } catch (cause) {
      if (mounted.current) {
        updateReader(id, {
          error: cause instanceof Error ? cause.message : 'Could not read this source.',
        })
      }
    }
  }

  function searchForm() {
    return (
      <form className="w-browser-bar" onSubmit={submit}>
        <SearchField
          label="search the web"
          placeholder="Search the web…"
          value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          className="w-browser-field"
        />
        <Button variant="action" type="submit">Search</Button>
      </form>
    )
  }

  const wide = sizeDims(size).w >= 3 || mode === 'fullscreen'

  return (
    <div className="w-browser" data-wide={wide || undefined}>
      {searchForm()}
      {!session && (
        <p className="w-browser-note">
          search, or open a result —{' '}
          {source === fixtureSource ? 'offline sample results.' : 'agent analyzes results and opens the best widget.'}
        </p>
      )}

      {(session || readers.length > 0) && (
        <div className="bw-workspace" data-has-readers={readers.length > 0 || undefined}>
          {session && (
            <Panel flush className="bw-window bw-results" aria-label="Search results window">
              <header className="bw-chrome">
                <Label>Web search</Label>
                <IconButton label="Close search results" onClick={closeResults}>×</IconButton>
              </header>

              <div className="bw-result-head">
                <h2>{session.query}</h2>
                {routedLabel && <p className="bw-routed" role="status">{routedLabel}</p>}
              </div>

              {notice && <Text className="bw-message">{notice}</Text>}
              {error && <MediaStates state="error" message={error} />}

              {busy && !hits.length && <MediaStates state="loading" />}
              {!busy && !error && !hits.length && <MediaStates state="empty" emptyHint="No results for this search" />}
              <ol className="bw-list" ref={resultsList}>
                {hits.map(hit => (
                  <li key={hit.url}>
                    <SearchHit title={hit.title} url={hit.url} source={hit.source}
                      snippet={hit.snippet} onOpen={() => void read(hit)} />
                  </li>
                ))}
              </ol>

              <footer className="bw-footer">
                <Label role="status">{busy ? 'Searching…' : `${hits.length} results`}</Label>
                <Button
                  variant="action"
                  disabled={busy || (!cursor && !error)}
                  onClick={() => void load(session.query, cursor, session.agent)}
                >
                  {busy ? 'Loading…' : error ? 'Retry search' : cursor ? 'More results' : 'End of results'}
                </Button>
              </footer>
            </Panel>
          )}

          {readers.length > 0 && (
            <div className="bw-readers" aria-label="Open readers">
              {readers.map(reader => {
                const { id, hit, content } = reader
                const widgetPayload =
                  content?.kind === 'article' || content?.kind === 'video' ? content : undefined

                return (
                  <Panel flush key={id} className="bw-window bw-reader" aria-label={`Reader ${id}: ${hit.title}`}>
                    <header className="bw-chrome">
                      <Label>Reader {id} · {hit.source}</Label>
                      <IconButton
                        label={`Close reader ${id}`}
                        onClick={() => setReaders(previous => previous.filter(item => item.id !== id))}
                      >
                        ×
                      </IconButton>
                    </header>

                    <div className="bw-reader-body">
                      {content ? (
                        <>
                          {content.notice && <p className="bw-message">{content.notice}</p>}
                          {widgetPayload && (
                            <Button
                              variant="action"
                              onClick={() => updateReader(id, { reply: showInWidget(widgetPayload, commands) })}
                            >
                              open as widget
                            </Button>
                          )}
                          {reader.reply && <p className="bw-message" role="status">{reader.reply}</p>}
                          <ReaderContent payload={content} url={hit.url} size={size} mode={mode} />
                        </>
                      ) : (
                        <>
                          <h2>{hit.title}</h2>
                          <MediaStates state={reader.error ? 'error' : 'loading'} message={reader.error} />
                        </>
                      )}
                    </div>

                    {/^https?:\/\//i.test(hit.url) && (
                      <a
                        className="bw-original"
                        href={hit.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(event) => {
                          if (!isTauri()) return
                          event.preventDefault()
                          void openUrl(hit.url)
                        }}
                      >
                        Open original ↗
                      </a>
                    )}
                  </Panel>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ReaderContent({
  payload,
  url,
  size,
  mode,
}: Pick<AppProps, 'size' | 'mode'> & { payload: ReadPayload; url: string }) {
  switch (payload.kind) {
    case 'article':
      return (
        <ArticleReader
          className="w-browser-article"
          title={payload.title}
          blocks={payload.blocks}
          evidenceRefs={payload.evidenceRefs}
          layoutKey={`${size}:${mode}`}
        />
      )
    case 'image':
      return (
        <MediaSurface
          src={payload.src}
          alt={payload.alt}
          source={payload.source}
          fit="contain"
          caption={url}
        />
      )
    case 'video':
      return (
        <VideoPlayer
          className="w-browser-player"
          src={payload.src}
          embedUrl={payload.embedUrl}
          title={payload.title}
          poster={payload.poster}
          source={payload.source}
          density={sizeDims(size).h === 1 && mode !== 'fullscreen' ? 'min' : 'full'}
          mode={mode}
        />
      )
  }
}