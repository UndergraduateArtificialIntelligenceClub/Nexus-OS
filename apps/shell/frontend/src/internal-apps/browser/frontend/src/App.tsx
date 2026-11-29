import { SearchHit } from '@/internal-apps/search-results/SearchHit'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { showInWidget } from '@/apps/mediaInbox'
import type { AppProps } from '@/apps/types'
import { ArticleReader, Button, IconButton, Input, Label, MediaStates, MediaSurface, Panel, SearchField, Text, VideoPlayer, useDesktopCommands } from '@/ui'
import { agentSearch } from './agentSearch'
import { retrievalSource } from './retrievalSource'
import { fixtureSource, type BrowserSource, type ReadPayload, type SearchPayload } from './source'
import './browser.css'

const browserSource =
  import.meta.env.MODE === 'test' || import.meta.env.VITE_BROWSER_RETRIEVAL === '0'
    ? fixtureSource
    : retrievalSource

const DEFAULT_LIMIT = 5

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
  limit: number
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
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(DEFAULT_LIMIT)
  const [session, setSession] = useState<SearchSession | null>(null)
  const [hits, setHits] = useState<Hit[]>([])
  const [cursor, setCursor] = useState<string>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [readers, setReaders] = useState<OpenReader[]>([])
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

  async function load(term: string, count: number, next?: string, agent = false, received?: SearchPayload) {
    const version = ++sequence.current
    const isCurrent = () => mounted.current && sequence.current === version

    setBusy(true)
    setError('')

    if (!next) {
      setSession({ query: term, limit: count, agent })
      setHits([])
      setCursor(undefined)
      setNotice('')
    }

    try {
      const page = received ?? (
        agent && !next && source === retrievalSource
          ? await agentSearch(term, isCurrent)
          : await source.search(term, count, next))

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
      setLimit(DEFAULT_LIMIT)
      void load(request.query, DEFAULT_LIMIT, undefined, true, request.page)
    }
  }, [pendingSearch, consumeSearch])

  function submit(event: FormEvent) {
    event.preventDefault()
    const term = query.trim()
    if (term) void load(term, limit)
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
        <label className="bw-count-label">
          <Label>Count</Label>
          <Input
            className="bw-count"
            type="number"
            aria-label="Results per page"
            title="Results per page"
            min={1}
            max={10}
            required
            value={limit || ''}
            onChange={event => setLimit(Number(event.currentTarget.value))}
          />
        </label>
        <Button variant="action" type="submit">Search</Button>
      </form>
    )
  }

  return (
    <div className="w-browser" data-wide={size === '4x2' || mode === 'fullscreen' || undefined}>
      {session ? (
        <Button className="w-browser-back" onClick={closeResults}>
          Close results
        </Button>
      ) : (
        <>
          {searchForm()}
          <p className="w-browser-note">
            search, or open a result —{' '}
            {source === fixtureSource ? 'offline sample results.' : 'connected to the local retrieval engine.'}
          </p>
        </>
      )}

      {createPortal(
        <div className="bw-workspace">
          {session && (
            <Panel flush className="bw-window bw-results" aria-label="Search results window">
              <header className="bw-chrome">
                <Label>Web search</Label>
                <IconButton label="Close search results" onClick={closeResults}>×</IconButton>
              </header>

              <div className="bw-result-head">
                <h2>{session.query}</h2>
                {searchForm()}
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
                  onClick={() => void load(session.query, session.limit, cursor, session.agent)}
                >
                  {busy ? 'Loading…' : error ? 'Retry search' : cursor ? `Next ${session.limit} results` : 'End of results'}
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
                      <a className="bw-original" href={hit.url} target="_blank" rel="noopener noreferrer">
                        Open original ↗
                      </a>
                    )}
                  </Panel>
                )
              })}
            </div>
          )}
        </div>,
        document.body,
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
          poster={payload.poster}
          source={payload.source}
          density={size === '2x1' && mode !== 'fullscreen' ? 'min' : 'full'}
          mode={mode}
        />
      )
  }
}