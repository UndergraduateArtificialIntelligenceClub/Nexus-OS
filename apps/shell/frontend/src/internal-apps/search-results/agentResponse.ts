import type { RunResponse } from '@/types/agentEvents'
import type { WebSearchResult } from '@/types/search'
import type { DesktopStore } from '@/wm/desktopStore'
import { sampleResults } from './fixtures'

export function sampleSearchResponse(query: string): RunResponse {
  const results = sampleResults.results.filter(hit => hit.kind === 'web')
    .map(hit => ({ title: hit.title, url: hit.url, snippet: hit.snippet ?? '', source: hit.source_name }))
  return { speech: 'Showing sample web results.', widgets: [{ kind: 'search', query, results }] }
}

// Loose widgets can share a response with typed search widgets on the engine wire.
export function displaySearchResponse(response: RunResponse, desktop: DesktopStore): string {
  for (const widget of response.widgets) {
    if (widget.kind !== 'search' || typeof widget.query !== 'string' || !Array.isArray(widget.results)) continue
    const results: WebSearchResult[] = []
    for (const hit of widget.results) {
      if (!hit || typeof hit.url !== 'string' || !/^https?:\/\//i.test(hit.url)
        || typeof hit.title !== 'string' || typeof hit.source !== 'string') continue
      if (results.some(existing => existing.url === hit.url)) continue
      results.push({ kind: 'web', id: hit.url, url: hit.url, title: hit.title,
        source_name: hit.source, snippet: typeof hit.snippet === 'string' ? hit.snippet : '' })
    }
    return desktop.presentSearch({ query: widget.query, results }) ?? response.speech
  }
  return response.speech
}
