import { beforeEach, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getMedia, resetInboxForTests } from '@/apps/mediaInbox'
import { DesktopProvider, createDesktopStore, defaultDesktop, type DesktopState } from '@/wm/desktopStore'
import { fixtureSource, type BrowserSource } from './source'
import { BrowserApp, BrowserWorkspace } from './App'

beforeEach(() => {
  localStorage.clear()
  resetInboxForTests()
})

function renderBrowser(size: '2x2' | '4x2' = '2x2', desk?: DesktopState) {
  return render(
    <DesktopProvider initial={desk}>
      <BrowserApp instanceId="test" size={size} mode="widget" />
    </DesktopProvider>,
  )
}

it('shows the honest home note before any search', () => {
  renderBrowser()
  expect(screen.getByText(/search, or open a result/)).toBeVisible()
})

it('does nothing on an empty query', async () => {
  const user = userEvent.setup()
  renderBrowser()

  await user.type(screen.getByLabelText(/search the web/i), '{Enter}')
  expect(screen.getByText(/search, or open a result/)).toBeVisible()
})

it('searches, opens independent readers, and returns to the search form', async () => {
  const user = userEvent.setup()
  renderBrowser('4x2')

  await user.type(screen.getByLabelText(/search the web/i), 'grid{Enter}')
  expect(await screen.findByText('4 results')).toBeVisible()

  const result = screen.getByRole('button', { name: /grid snapping/i })
  await user.click(result)
  expect(await screen.findByText('Cells, not pixels')).toBeVisible()
  expect(screen.getByText('wm/layout.ts')).toBeVisible()

  await user.click(result)
  expect(await screen.findByRole('button', { name: 'Close reader 2' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Close reader 1' }))
  expect(screen.getByRole('button', { name: 'Close reader 2' })).toBeVisible()
  expect(screen.getByRole('region', { name: 'Search results window' })).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Close search results' }))
  expect(screen.getByText(/search, or open a result/)).toBeVisible()
})

it('uses the source’s page size and follows its continuation cursor', async () => {
  const user = userEvent.setup()
  const source: BrowserSource = {
    ...fixtureSource,
    search(query, limit, cursor) {
      expect(limit).toBeUndefined()
      return fixtureSource.search(query, 2, cursor)
    },
  }
  render(<DesktopProvider><BrowserWorkspace source={source} /></DesktopProvider>)
  expect(screen.queryByRole('spinbutton')).toBeNull()
  await user.type(screen.getByLabelText(/search the web/i), 'grid{Enter}')

  expect(await screen.findByText('2 results')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'More results' }))
  expect(await screen.findByText('4 results')).toBeVisible()
  expect(screen.getByRole('button', { name: 'End of results' })).toBeDisabled()
})

it('sends an article to the reader widget and clears its reply when the reader closes', async () => {
  const user = userEvent.setup()
  const store = createDesktopStore(defaultDesktop())
  store.close('clock')
  renderBrowser('4x2', store.getState())

  await user.type(screen.getByLabelText(/search the web/i), 'grid{Enter}')
  await user.click(await screen.findByRole('button', { name: /grid snapping/i }))
  expect(await screen.findByText('Cells, not pixels')).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'open as widget' }))
  expect(getMedia('article')?.title).toMatch(/grid snapping/i)
  expect(await screen.findByText('placed reader.')).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Close reader 1' }))
  expect(screen.queryByText('placed reader.')).toBeNull()
  expect(screen.getByRole('region', { name: 'Search results window' })).toBeVisible()
})

it('plays the fixture clip in the player and offers it to the video widget', async () => {
  const user = userEvent.setup()
  renderBrowser('4x2')

  await user.type(screen.getByLabelText(/search the web/i), 'all-hands{Enter}')
  await user.click(await screen.findByRole('button', { name: /all-hands/i }))
  const player = await screen.findByRole('group', { name: /video player/i })
  expect(player).toBeVisible()
  expect(player.querySelector('video')).toHaveAttribute('src', '/fixtures/test-pattern.mp4')

  await user.click(screen.getByRole('button', { name: 'open as widget' }))
  expect(getMedia('video')?.src).toBe('/fixtures/test-pattern.mp4')
  expect(await screen.findByText('placed video.')).toBeVisible()
})

it('offers no widget for an image', async () => {
  const user = userEvent.setup()
  renderBrowser('4x2')

  await user.type(screen.getByLabelText(/search the web/i), 'metrics{Enter}')
  await user.click(await screen.findByRole('button', { name: /weekly metrics/i }))
  const reader = await screen.findByRole('region', { name: /Reader 1: Weekly metrics/i })
  await waitFor(() => expect(reader.querySelector('.nx-media-img')).toBeVisible())
  expect(screen.queryByRole('button', { name: 'open as widget' })).toBeNull()
})