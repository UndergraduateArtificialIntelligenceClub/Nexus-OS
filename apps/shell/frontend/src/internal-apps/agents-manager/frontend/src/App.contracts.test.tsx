import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DesktopContext, createDesktopStore } from '@/wm/desktopStore'
import { requestOpenInFiles, subscribeOpenInFiles } from '@/apps/filesLink'
import { AgentsManager } from './App'
import { liveRosterSource } from './roster'
import { T0, agent, fakeFeed } from './testFeed'

// #60/#61: the roster row detail links artifacts into the Files viewer and
// surfaces per-agent permissions read-only (editing lives in Tools manager).

const renderDetail = async (rows = [
  agent('task:report', {
    role: 'knowledge',
    label: 'write report',
    last_activity: 'blocked by agent policy: network (agent_policy:group:network.web)',
    permissions: {
      denied_tools: ['open_application'],
      denied_capability_groups: ['network.web'],
      denied_arguments: [],
    },
    artifacts: [{
      artifact_id: 'artifact:abc',
      path: 'fixture://artifacts/research-report.md',
      title: 'Research report',
      media_type: 'text/markdown',
    }],
  }),
]) => {
  const harness = fakeFeed()
  const store = createDesktopStore({})
  const open = vi.spyOn(store, 'open')
  const source = liveRosterSource(harness.feed, () => Date.parse(T0) + 10_000)
  render(
    <DesktopContext.Provider value={store}>
      <AgentsManager
        instanceId="agents-contracts"
        mode="widget"
        size="2x2"
        source={source}
        now={Date.parse(T0) + 10_000}
      />
    </DesktopContext.Provider>,
  )
  await act(async () => {
    harness.connect(true)
    harness.lists[0].resolve(rows)
  })
  return { open }
}

describe('roster row detail contracts', () => {
  it('shows narrowed permissions read-only with no editing controls', async () => {
    await renderDetail()
    const perms = screen.getByTestId('agents-permissions')
    expect(perms).toHaveTextContent('network, open_application')
    expect(perms.tagName).toBe('DD')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByTestId('agents-detail')).toHaveTextContent(
      'blocked by agent policy: network (agent_policy:group:network.web)',
    )
  })

  it('says when an agent has no restrictions', async () => {
    await renderDetail([agent('task:free')])
    expect(screen.getByTestId('agents-permissions')).toHaveTextContent('no restrictions')
    expect(screen.getByTestId('agents-artifacts')).toHaveTextContent('none')
  })

  it('links an artifact into the Files viewer (#60)', async () => {
    const received: string[] = []
    const unsubscribe = subscribeOpenInFiles((path) => received.push(path))
    const { open } = await renderDetail()

    const link = screen.getByRole('button', { name: 'Research report' })
    expect(link).toHaveAttribute('data-path', 'fixture://artifacts/research-report.md')
    await userEvent.click(link)

    expect(received).toEqual(['fixture://artifacts/research-report.md'])
    expect(open).toHaveBeenCalledWith('files')
    unsubscribe()
  })

  it('replays the last artifact request to a late Files subscriber', () => {
    const received: string[] = []
    requestOpenInFiles('fixture://artifacts/research-report.md')
    const unsubscribe = subscribeOpenInFiles((path) => received.push(path))
    expect(received).toEqual(['fixture://artifacts/research-report.md'])
    unsubscribe()
  })
})
