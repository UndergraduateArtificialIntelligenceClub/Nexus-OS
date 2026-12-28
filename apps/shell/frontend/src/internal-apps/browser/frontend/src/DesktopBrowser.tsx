import type { AppProps } from '@/apps/types'
import type { SearchResult } from '@/types/search'
import { Button } from '@/ui'
import { useDesktop } from '@/wm/desktopStore'
import { previewUrl, sampleResults } from '@/internal-apps/search-results/fixtures'
import { sizeDims } from '@/wm/layout'
import { BrowserApp } from './App'
import { Reader } from './Reader'
import type { ReadPayload } from './source'

function readerPayload(hit: SearchResult): ReadPayload {
  switch (hit.kind) {
    case 'image':
      return { kind: 'image', src: previewUrl(hit.image_url)!, alt: hit.alt_text ?? hit.title, source: hit.source_name }
    case 'video':
      return { kind: 'video', src: '', poster: previewUrl(hit.thumbnail_url), source: hit.source_name }
    case 'web':
      return {
        kind: 'article', title: hit.title, evidenceRefs: [hit.url],
        blocks: [{ kind: 'paragraph', text: hit.url === sampleResults.results[0].url
          ? 'Each desktop window claims whole cells on a six-column, four-row grid. Resize a window to change how many cells it occupies. Minimize it to free the cells for another app.'
          : hit.snippet || 'No excerpt is available for this source.' }],
      }
  }
}

export function DesktopBrowser(props: AppProps) {
  const { state, store } = useDesktop()
  const hit = state.searchReader
  if (!hit) return <BrowserApp {...props} pendingSearch={state.browserSearch} consumeSearch={store.consumeBrowserSearch} />
  return <div className="w-browser">
    <div><Button onClick={store.leaveSearchReader}>Back to results</Button></div>
    <Reader payload={readerPayload(hit)} url={hit.url} wide={props.mode === 'fullscreen' || sizeDims(props.size).w >= 3} />
  </div>
}
