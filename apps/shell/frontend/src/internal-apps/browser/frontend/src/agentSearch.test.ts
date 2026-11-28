import { afterEach, expect, it, vi } from 'vitest'
import { createEngineClient } from '@/shell/agent/engineClient'
import { agentSearch } from './agentSearch'

afterEach(() => vi.restoreAllMocks())

it('uses the approved run page, including its continuation, without a second search', async () => {
  const responses = [
    { run_id: 'run' },
    { status: 'awaiting_input', interrupt: { kind: 'confirm', message: 'Search for eggs?' } },
    { status: 'running' },
    { status: 'completed', response: { speech: 'Done', widgets: [{ kind: 'search', query: 'eggs',
      results: [{ title: 'Eggs', url: 'https://example.org/eggs', source: 'Example', snippet: 'A guide' }],
      cursor: 'next-page', notice: 'Provider warning' }] } },
  ]
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(responses.shift()))
  const client = createEngineClient({ baseUrl: '', fetchImpl })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const page = await agentSearch('eggs', () => true, client)
  expect(page.cursor).toBe('next-page')
  expect(page.notice).toBe('Provider warning')
  expect(page.results[0].url).toBe('https://example.org/eggs')
  expect(window.confirm).toHaveBeenCalledWith('Search for eggs?')
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/agent/runs', '/api/v1/agent/runs/run', '/api/v1/agent/runs/run/resume', '/api/v1/agent/runs/run',
  ])
})
