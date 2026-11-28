import type { SearchResult } from '@/types/search'
import { MediaStates, SourceBadge } from '@/ui'
import { previewUrl, type ResultSet } from './fixtures'
import './results.css'

export type SearchView =
  | { status: 'ready'; data: ResultSet }
  | { status: 'loading' | 'error' | 'rate-limit'; message?: string }

interface Props {
  view: SearchView
  onRead: (hit: SearchResult) => void
  compact?: boolean
}

export function SearchResults({ view, onRead, compact }: Props) {
  if (view.status !== 'ready') return <MediaStates state={view.status} message={view.message} />
  const { query, results } = view.data
  if (!results.length) return <MediaStates state="empty" emptyHint={`No results for “${query}”`} />
  return <div className="nx-search-results" data-compact={compact || undefined}>
    <header><h2>{query}</h2><span>{results.length} {results.length === 1 ? 'result' : 'results'}</span></header>
    {(['web', 'image', 'video'] as const).map(kind => {
      const hits = results.filter(hit => hit.kind === kind)
      if (!hits.length) return null
      const label = { web: 'Web', image: 'Images', video: 'Videos' }[kind]
      return <section key={kind} aria-label={label}>
        <h3>{label}</h3>
        <ul className={`nx-search-${kind}`}>{hits.map(hit => <li key={hit.id}>
          <button type="button" onClick={() => onRead(hit)}>
            {hit.kind === 'image' && <img src={previewUrl(hit.thumbnail_url)} alt={hit.alt_text ?? ''} />}
            {hit.kind === 'video' && hit.thumbnail_url && <img src={previewUrl(hit.thumbnail_url)} alt="" />}
            <strong>{hit.title}</strong>
            {hit.kind === 'web' && hit.snippet && !compact && <p>{hit.snippet}</p>}
            <SourceBadge source={hit.source_name} />
            {hit.kind === 'video' && hit.duration_seconds != null && <small>{Math.floor(hit.duration_seconds / 60)}:{String(hit.duration_seconds % 60).padStart(2, '0')}</small>}
          </button>
        </li>)}</ul>
      </section>
    })}
  </div>
}
