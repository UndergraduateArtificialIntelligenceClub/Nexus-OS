import { useState } from 'react'
import type { AppProps } from '@/apps/types'
import { sizeDims } from '@/wm/layout'
import { useDesktop } from '@/wm/desktopStore'
import { SearchResults } from './SearchResults'
import { sampleResults } from './fixtures'

export function DesktopResults({ size, mode }: AppProps) {
  const { state, store } = useDesktop()
  const [error, setError] = useState('')
  const { w, h } = sizeDims(size)
  return <>
    {error && <p role="alert">{error}</p>}
    <SearchResults view={{ status: 'ready', data: state.searchResults ?? sampleResults }}
      compact={mode !== 'fullscreen' && w === 1 && h === 1}
      onRead={hit => setError(store.openSearchReader(hit) ?? '')} />
  </>
}
