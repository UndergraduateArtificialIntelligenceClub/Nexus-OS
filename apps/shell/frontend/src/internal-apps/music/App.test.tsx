import { afterEach, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/ui/testing/fixtures'
import { MusicApp, SpotifySettings } from './App'

afterEach(() => vi.unstubAllGlobals())

it('refreshes Settings immediately after disconnecting', async () => {
  let connected = true
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/disconnect') && options.method === 'PUT') connected = false
    return Response.json({ connected })
  })
  renderWithProviders(<SpotifySettings />)
  await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
  expect(await screen.findByText('Disconnected')).toBeVisible()
  expect(screen.getByLabelText('Spotify client ID')).toBeVisible()
})

it('explains setup without exposing playback controls', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ connected: false }))
  renderWithProviders(<MusicApp />)
  expect(await screen.findByText(/Connect Spotify in Settings/)).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})

it('routes track changes and search through the agent', async () => {
  const user = userEvent.setup()
  const agent = vi.fn((text: string) => ({ text }))
  vi.stubGlobal('fetch', async () => Response.json({
    connected: true, playing: true, title: 'Moonrise', artist: 'The Sea', volume: 44,
  }))
  renderWithProviders(<MusicApp />, { agent })
  expect(await screen.findByText('Moonrise')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Pause' }))
  await user.click(screen.getByRole('button', { name: 'Next track' }))
  await user.type(screen.getByLabelText('Spotify search'), 'Northern Lights{Enter}')
  expect(agent.mock.calls.map(([text]) => text)).toEqual([
    'pause spotify', 'next spotify', 'play track named Northern Lights on spotify',
  ])
})

it('uses desktop commands on Windows without a Spotify account', async () => {
  const user = userEvent.setup()
  const agent = vi.fn((text: string) => ({ text }))
  vi.stubGlobal('fetch', async () => Response.json({ connected: false, desktop: true }))
  renderWithProviders(<MusicApp />, { agent })
  await user.click(await screen.findByText(/Open Spotify/))
  await user.click(screen.getByText('Play / Pause'))
  await user.click(screen.getByLabelText('Volume up'))
  await user.type(screen.getByLabelText('Spotify search'), 'Blue Sky{Enter}')
  expect(agent.mock.calls.map(([text]) => text)).toEqual([
    'open spotify', 'desktop media toggle', 'desktop media volume up', 'spotify search Blue Sky',
  ])
})

it('requires a valid client ID before connecting', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ connected: false }))
  renderWithProviders(<SpotifySettings />)
  const button = screen.getByRole('button', { name: 'Connect Spotify' })
  expect(button).toBeDisabled()
  await userEvent.type(screen.getByLabelText('Spotify client ID'), 'a'.repeat(32))
  expect(button).toBeEnabled()
})
