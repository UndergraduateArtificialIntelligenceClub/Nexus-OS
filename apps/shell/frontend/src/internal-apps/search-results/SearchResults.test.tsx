import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AppHost } from '@/shell/AppHost'
import { runCommand } from '@/shell/agent/runCommand'
import { createDesktopStore, defaultDesktop, DesktopProvider, useDesktop } from '@/wm/desktopStore'
import { searchPageFromResponse } from './agentResponse'
import { SearchResults } from './SearchResults'
import { sampleResults } from './fixtures'

it('renders ranked web rows, image thumbnails and timed video cards', () => {
  const read = vi.fn()
  render(<SearchResults view={{ status: 'ready', data: sampleResults }} onRead={read} />)
  const images = within(screen.getByRole('region', { name: 'Images' }))
  expect(images.getAllByRole('img')).toHaveLength(2)
  expect(screen.getByRole('region', { name: 'Videos' })).toHaveTextContent('1:23')
  for (const hit of sampleResults.results) {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(hit.title) }))
    expect(read).toHaveBeenLastCalledWith(hit)
  }
})

it('announces loading, empty results, failures and provider limits', () => {
  const read = vi.fn()
  const { rerender } = render(<SearchResults view={{ status: 'loading' }} onRead={read} />)
  expect(screen.getByRole('status', { name: 'loading' })).toBeVisible()
  rerender(<SearchResults view={{ status: 'ready', data: { query: 'stars', results: [] } }} onRead={read} />)
  expect(screen.getByText('No results for “stars”')).toBeVisible()
  rerender(<SearchResults view={{ status: 'error', message: 'Search timed out' }} onRead={read} />)
  expect(screen.getByRole('alert')).toHaveTextContent('Search timed out')
  rerender(<SearchResults view={{ status: 'rate-limit' }} onRead={read} />)
  expect(screen.getByRole('alert')).toHaveTextContent('Try again later')
})

function TestDesk() {
  const { state, store } = useDesktop()
  const focused = state.instances.find(it => it.id === state.focusedId)
  return <>
    <button onClick={() => runCommand('search for desktop layouts', {
      desktop: store, theme: 'light', moveAvatar: vi.fn(), setTheme: vi.fn(), showDock: vi.fn(),
    })}>Ask agent</button>
    {focused && <AppHost instance={focused} />}
  </>
}

it('opens the shared Browser results and keeps the list visible beside each new reader', async () => {
  render(<DesktopProvider initial={{ pages: { 'desktop-1': { instances: [], focusedId: null } }, activePageId: 'desktop-1', instances: [], focusedId: null, stickyAppIds: [] }}><TestDesk /></DesktopProvider>)
  fireEvent.click(screen.getByText('Ask agent'))
  const results = within(await screen.findByRole('region', { name: 'Search results window' }))
  expect(results.getByRole('heading', { name: 'desktop layouts' })).toBeVisible()
  const hit = await results.findByRole('button', { name: /Grid snapping/i })
  fireEvent.click(hit)
  fireEvent.click(hit)
  expect(await screen.findByRole('button', { name: 'Close reader 2' })).toBeVisible()
  expect(results.getByText('End of results')).toBeVisible()
})

it('fits the fixture widget on the first-launch grid', () => {
  const desktop = createDesktopStore(defaultDesktop())
  desktop.open('search-results')
  expect(desktop.find('search-results')?.size).toBe('1x1')
})

it('reads the page cursor and warnings and ignores unrelated widgets and unsafe links', () => {
  const page = searchPageFromResponse({ speech: '', widgets: [{ kind: 'article' }, { kind: 'search',
    query: 'new query', cursor: 'next', notice: 'Partial results',
    results: [{ title: 'invalid', url: 'javascript:alert(1)', source: 'test' }] }] })
  expect(page).toMatchObject({ query: 'new query', cursor: 'next', notice: 'Partial results', results: [] })
})
