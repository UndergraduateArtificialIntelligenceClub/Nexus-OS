import { useState } from 'react'
import type { AppProps } from '@/apps/types'
import { useDesktop } from '@/wm/desktopStore'
import { SearchResults } from './SearchResults'
import { sampleResults } from './fixtures'

export function DesktopResults({ size, mode }: AppProps) {
  const { state, store } = useDesktop()
  const [error, setError] = useState('')
  return <>
    {error && <p role="alert">{error}</p>}
    <SearchResults view={{ status: 'ready', data: state.searchResults ?? sampleResults }}
      compact={mode !== 'fullscreen' && size === '1x1'}
      onRead={hit => setError(store.openSearchReader(hit) ?? '')} />
  </>
}
