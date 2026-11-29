import { invoke, isTauri } from '@tauri-apps/api/core'
import type { FetchPageToolResponse, SearchWebToolResponse } from '@/types/search'
import type { BrowserSource } from './source'

async function post<T>(path: string, body: object): Promise<T> {
  if (isTauri()) return invoke<T>('web_retrieval', { route: path, body })
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) {
    const failure = await response.json().catch(() => null)
    throw new Error(failure?.error?.message || `Retrieval service unavailable (HTTP ${response.status}).`)
  }
  return response.json()
}

export const retrievalSource: BrowserSource = {
  async search(query, limit, cursor) {
    const data = await post<SearchWebToolResponse>('/api/v1/web/search', { query, limit, cursor })
    return {
      kind: 'search',
      query: data.query,
      cursor: data.page?.next_cursor ?? undefined,
      results: data.results.map(({ title, url, snippet, source_name }) => ({
        title, url, snippet: snippet ?? '', source: source_name,
      })),
      notice: data.warnings.map(warning => warning.message).join(' '),
    }
  },

  async open(url) {
    const data = await post<FetchPageToolResponse>('/api/v1/web/browse', { url })
    const { article } = data
    return {
      kind: 'article',
      title: article.title,
      blocks: article.text.split(/\n+/).filter(Boolean).map(text => ({ kind: 'paragraph', text })),
      evidenceRefs: [...new Set([article.original_url, article.final_url])],
      notice: data.warnings.map(warning => warning.message).join(' '),
    }
  },
}
