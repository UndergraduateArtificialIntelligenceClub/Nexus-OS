import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { SearchField } from '@/ui'
import type { AppProps } from '@/apps/types'
import { fixtureSource, type BrowserSource, type ReadPayload, type SearchPayload } from './source'
import { retrievalSource } from './retrievalSource'
import { agentSearch } from './agentSearch'
import { Reader } from './Reader'
import './browser.css'

const source = import.meta.env.DEV && import.meta.env.VITE_BROWSER_RETRIEVAL === '1' ? retrievalSource : fixtureSource
type Hit = SearchPayload['results'][number]
type OpenReader = { id: number; hit: Hit; content?: ReadPayload; error?: string }

interface AgentOrigin {
  pendingSearch?: { query: string }
  consumeSearch?: () => { query: string } | undefined
}

export function BrowserApp(props: AppProps & AgentOrigin) {
  return <BrowserWorkspace source={source} pendingSearch={props.pendingSearch} consumeSearch={props.consumeSearch} />
}

export function BrowserWorkspace({ source, pendingSearch, consumeSearch }: { source: BrowserSource } & AgentOrigin) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(5)
  const [session, setSession] = useState<{query: string; limit: number; agent: boolean} | null>(null)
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
    return () => { mounted.current = false }
  }, [])

  async function load(term: string, count: number, next?: string, agent = false) {
    const version = ++sequence.current
    setBusy(true)
    setError('')
    if (!next) {
      setSession({ query: term, limit: count, agent })
      setHits([])
      setCursor(undefined)
      setNotice('')
    }
    try {
      const page = agent && !next && source === retrievalSource
        ? await agentSearch(term, () => mounted.current && version === sequence.current)
        : await source.search(term, count, next)
      if (sequence.current !== version) return
      const previousCount = next ? hits.length : 0
      setHits(previous => {
        const items = next ? [...previous] : []
        const seen = new Set(items.map(item => item.url))
        for (const hit of page.results) {
          if (!seen.has(hit.url)) items.push(hit)
          seen.add(hit.url)
        }
        return items
      })
      setCursor(page.cursor)
      setNotice(page.notice ?? '')
      if (next) requestAnimationFrame(() => resultsList.current?.children[previousCount]?.scrollIntoView?.({ block: 'start' }))
    } catch (cause) {
      if (sequence.current === version) setError(cause instanceof Error ? cause.message : 'Search failed.')
    } finally {
      if (sequence.current === version) setBusy(false)
    }
  }

  useEffect(() => {
    const request = pendingSearch && consumeSearch?.()
    if (request) {
      setQuery(request.query)
      setLimit(5)
      void load(request.query, 5, undefined, true)
    }
  }, [pendingSearch, consumeSearch])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (query.trim()) void load(query.trim(), limit)
  }

  async function read(hit: Hit) {
    const id = ++readerId.current
    setReaders(previous => [{ id, hit }, ...previous])
    try {
      const content = await source.open(hit.url)
      setReaders(previous => previous.map(r => r.id === id ? { ...r, content } : r))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not read this source.'
      setReaders(previous => previous.map(r => r.id === id ? { ...r, error: message } : r))
    }
  }

  function closeResults() {
    sequence.current++
    setSession(null)
    setBusy(false)
  }

  function searchForm() {
    return <form className="w-browser-bar" onSubmit={submit}>
      <SearchField label="search the web" placeholder="Search the web…" value={query}
        onChange={e => setQuery(e.currentTarget.value)} className="w-browser-field" />
      <label className="bw-count-label">Count <input className="bw-count" type="number" aria-label="Results per page" title="Results per page"
        min={1} max={10} required value={limit || ''} onChange={e => setLimit(Number(e.currentTarget.value))} /></label>
      <button className="bw-action" type="submit">Search</button>
    </form>
  }

  return <div className="w-browser">
    {!session && searchForm()}
    {!session && <p className="w-browser-note">search, or open a result — {source === fixtureSource ? 'offline sample results.' : 'connected to the local retrieval engine.'}</p>}
    {session && <button className="w-browser-back" onClick={closeResults}>Close results</button>}
    {createPortal(<div className="bw-workspace">
      {session && <section className="bw-window bw-results" aria-label="Search results window">
        <header className="bw-chrome"><span>Web search</span><button aria-label="Close search results" onClick={closeResults}>×</button></header>
        <div className="bw-result-head"><h2>{session.query}</h2>{searchForm()}</div>
        {notice && <p className="bw-message">{notice}</p>}
        {error && <p role="alert" className="bw-message">{error}</p>}
        <ol className="bw-list" ref={resultsList}>
          {hits.map((hit, index) => <li key={hit.url}><button title={hit.url} onClick={() => void read(hit)}>
            <span className="bw-rank">{String(index + 1).padStart(2, '0')}</span>
            <span className="bw-hit"><small>{hit.source}</small><strong>{hit.title}</strong>
              {hit.snippet && <span>{hit.snippet}</span>}</span><span aria-hidden="true">↗</span>
          </button></li>)}
        </ol>
        <footer className="bw-footer"><span role="status">{busy ? 'Searching…' : `${hits.length} results`}</span>
          <button className="bw-action" disabled={busy || (!cursor && !error)}
            onClick={() => void load(session.query, session.limit, cursor, session.agent)}>
            {error ? 'Retry search' : cursor ? `Next ${session.limit} results` : busy ? 'Loading…' : 'End of results'}
          </button>
        </footer>
      </section>}
      {readers.length > 0 && <div className="bw-readers" aria-label="Open readers">
        {readers.map(r => <section key={r.id} className="bw-window bw-reader" aria-label={`Reader ${r.id}: ${r.hit.title}`}>
          <header className="bw-chrome"><span>Reader {r.id} · {r.hit.source}</span>
            <button aria-label={`Close reader ${r.id}`} onClick={() => setReaders(prev => prev.filter(item => item.id !== r.id))}>×</button></header>
          <div className="bw-reader-body">
            {r.content ? <>{r.content.notice && <p className="bw-message">{r.content.notice}</p>}
              <Reader payload={r.content} url={r.hit.url} wide /></> :
              <><h2>{r.hit.title}</h2><p role="status">{r.error || 'Reading source…'}</p></>}
          </div>
          {/^https?:\/\//i.test(r.hit.url) && <a className="bw-original" href={r.hit.url} target="_blank" rel="noopener noreferrer">Open original ↗</a>}
        </section>)}
      </div>}
    </div>, document.body)}
  </div>
}
