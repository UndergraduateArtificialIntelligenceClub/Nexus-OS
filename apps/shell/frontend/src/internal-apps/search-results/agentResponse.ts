import type { RunResponse } from '@/types/agentEvents'
import type { SearchPayload } from '@/internal-apps/browser/frontend/src/source'

export function searchPageFromResponse(response: RunResponse | null): SearchPayload {
  const widget = response?.widgets.find(item => item.kind === 'search')
  if (widget?.kind !== 'search' || typeof widget.query !== 'string' || !Array.isArray(widget.results)) {
    throw new Error(response?.speech || 'The agent returned no search page.')
  }
  const results: SearchPayload['results'] = []
  for (const hit of widget.results) {
    if (!hit || typeof hit.url !== 'string' || !/^https?:\/\//i.test(hit.url)
      || typeof hit.title !== 'string' || typeof hit.source !== 'string') continue
    results.push({ url: hit.url, title: hit.title, source: hit.source,
      snippet: typeof hit.snippet === 'string' ? hit.snippet : '' })
  }
  return { kind: 'search', query: widget.query, results,
    cursor: typeof widget.cursor === 'string' ? widget.cursor : undefined,
    notice: typeof widget.notice === 'string' ? widget.notice : undefined }
}
