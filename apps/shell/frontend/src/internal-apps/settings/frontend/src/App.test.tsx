import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/ui/testing/fixtures'
import { resetSharedSpacesForTests } from '@/shell/sharedSpaces'
import { createSpeechSink, SpeechSinkProvider } from '@/shell/voice/speechSink'
import { SettingsApp } from './App'
import type { EngineSettingsView } from '@/shell/agent/engineClient'

const renderSettings = (size: '1x1' | '2x1', sink = createSpeechSink({ fetchImpl: async () => new Response('', { status: 503 }) })) =>
  renderWithProviders(
    <SpeechSinkProvider sink={sink}>
      <SettingsApp instanceId="test" size={size} mode="widget" />
    </SpeechSinkProvider>,
  )

/** A complete GET /settings answer, so engine rows render without the desktop app. */
const ENGINE_VIEW: EngineSettingsView = {
  model_provider: 'none',
  model_name: 'llama3.1:8b',
  model_base_url: 'http://127.0.0.1:11434',
  model_timeout_seconds: 15,
  has_model_api_key: false,
  model_available: false,
  artifact_root: 'C:/Users/tester/.nexus/artifacts',
  approved_roots: ['C:/Users/tester/.nexus/artifacts'],
  auto_approve_reversible_write: false,
  auto_approve_network_tools: false,
  approval_ttl_seconds: 300,
  retrieval_mode: 'live',
  search_provider: 'duckduckgo-google',
  google_live_enabled: true,
  has_retrieval_token: true,
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

beforeEach(() => {
  localStorage.removeItem('nexus-voice-v1')
  // No engine by default: every fetch fails fast, and the engine/retrieval
  // sections fall back to their honest offline rows.
  vi.stubGlobal('fetch', vi.fn(async () => {
    throw new TypeError('engine unreachable')
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.removeItem('nexus-theme')
  window.localStorage.removeItem('nexus-motion')
  window.localStorage.removeItem('nexus-shared-spaces-v1')
  resetSharedSpacesForTests()
  delete document.documentElement.dataset.theme
})

describe('settings', () => {
  it('1x1 shows only the theme picker', () => {
    renderSettings('1x1')
    expect(screen.getByRole('radiogroup', { name: 'theme' })).toBeInTheDocument()
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.queryByText('desk')).toBeNull()
    expect(screen.queryByText('spotlight')).toBeNull()
  })

  it('starts on system and switches the real theme', async () => {
    const user = userEvent.setup()
    renderSettings('1x1')
    expect(screen.getByRole('radio', { name: 'system' })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('radio', { name: 'ink' }))
    expect(screen.getByRole('radio', { name: 'ink' })).toHaveAttribute('aria-checked', 'true')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem('nexus-theme')).toBe('dark')

    await user.click(screen.getByRole('radio', { name: 'system' }))
    expect(window.localStorage.getItem('nexus-theme')).toBeNull()
  })

  it('2x1 adds the theme hint, honest desk facts and the key legend', () => {
    renderSettings('2x1')
    const theme = screen.getByRole('group', { name: 'theme' })
    expect(theme).toHaveAccessibleDescription('system follows your OS')
    expect(screen.getByRole('group', { name: 'grid' })).toHaveTextContent('6 × 4')
    expect(screen.getByRole('group', { name: 'widgets open' })).toHaveTextContent(/\d+/)
    expect(screen.getByRole('group', { name: 'spotlight' })).toHaveTextContent('⌘K')
  })

  it('speak replies switch reflects stored mute and toggles with Space', async () => {
    localStorage.setItem('nexus-voice-v1', JSON.stringify({ muted: true }))
    const sink = createSpeechSink({ fetchImpl: async () => new Response('', { status: 503 }) })
    const user = userEvent.setup()
    renderSettings('2x1', sink)
    const toggle = screen.getByRole('switch', { name: 'speak replies' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(localStorage.getItem('nexus-voice-v1')).toBe(JSON.stringify({ muted: false }))
    expect(sink.muted).toBe(false)
  })

  it('overrides reduced motion and remembers the choice', async () => {
    const user = userEvent.setup()
    renderSettings('2x1')
    const row = screen.getByRole('group', { name: 'reduced motion' })
    expect(within(row).getByRole('radio', { name: 'system' })).toHaveAttribute('aria-checked', 'true')

    await user.click(within(row).getByRole('radio', { name: 'reduced' }))
    expect(within(row).getByRole('radio', { name: 'reduced' })).toHaveAttribute('aria-checked', 'true')
    expect(window.localStorage.getItem('nexus-motion')).toBe('reduced')

    await user.click(within(row).getByRole('radio', { name: 'system' }))
    expect(window.localStorage.getItem('nexus-motion')).toBeNull()
  })

  it('says the engine is unreachable instead of pretending', async () => {
    renderSettings('2x1')
    // The connection row is honest about the session...
    expect(await screen.findByText('offline')).toBeInTheDocument()
    // ...and the engine rows do not pretend to know configuration.
    expect(screen.getByRole('group', { name: 'engine' })).toHaveTextContent('start the engine')
    expect(screen.getByRole('group', { name: 'retrieval' })).toHaveTextContent('engine offline')
  })

  it('renders live engine settings and PUTs a committed change', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : null
      if (method !== 'GET') calls.push({ url: String(url), method, body })
      const settings = body ? { ...ENGINE_VIEW, ...body } : ENGINE_VIEW
      return jsonResponse({ settings })
    }))
    const user = userEvent.setup()
    renderSettings('2x1')

    // The engine's real values render (secrets stay flags). The session's
    // WebSocket is not connected in tests, so the connection row says offline.
    expect(await screen.findByText('offline')).toBeInTheDocument()
    const model = await screen.findByLabelText('model name')
    await waitFor(() => expect(model).toHaveValue('llama3.1:8b'))
    expect(screen.getByLabelText('model api key')).toHaveValue('')

    // Committing a model name PUTs to /api/v1/settings.
    await user.clear(model)
    await user.type(model, 'qwen2.5:7b{Enter}')
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].method).toBe('PUT')
    expect(calls[0].body).toEqual({ model_name: 'qwen2.5:7b' })
  })

  it('lets the user configure a shared folder and shared spaces even offline', async () => {
    const user = userEvent.setup()
    renderSettings('2x1')

    const folder = screen.getByLabelText('artifact root path')
    await user.type(folder, 'D:/NexusShared{Enter}')
    expect(JSON.parse(window.localStorage.getItem('nexus-shared-spaces-v1')!)).toMatchObject({
      sharedFolder: 'D:/NexusShared',
    })

    const spaceInput = screen.getByLabelText('add shared space path')
    await user.type(spaceInput, 'D:/Projects{Enter}')
    const list = await screen.findByRole('list', { name: 'configured shared spaces' })
    expect(within(list).getByText('D:/Projects')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'remove space D:/Projects' }))
    expect(screen.queryByRole('list', { name: 'configured shared spaces' })).toBeNull()
  })
})
