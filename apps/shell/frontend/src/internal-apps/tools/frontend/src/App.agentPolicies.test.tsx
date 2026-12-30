import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ToolsManager } from './App'
import { AGENT_POLICIES_KEY, createFixtureSource, withFallback } from './source'

// #61: per-agent narrowing is edited in the Tools manager (never the roster),
// and the engine's gateway reads it at call time.

describe('<ToolsManager> agent permissions (#61)', () => {
  beforeEach(() => localStorage.clear())

  it('auto-selects the group tools when denying a group, and persists it', async () => {
    render(<ToolsManager size="2x2" source={createFixtureSource({ delayMs: 0 })} />)
    await screen.findByText('file_search')

    fireEvent.click(screen.getByRole('button', { name: 'agent permissions' }))
    expect(screen.getByTestId('tools-agent-policies')).toBeInTheDocument()
    expect(screen.getByText('blocks all network tools')).toBeInTheDocument()
    expect(screen.getByText('blocks search_web only')).toBeInTheDocument()
    expect(screen.getByText('blocks fetch_page only')).toBeInTheDocument()

    const group = () => screen.getByRole('switch', { name: 'deny network for discovery' })
    const search = () => screen.getByRole('switch', { name: 'deny search_web for discovery' })
    const fetch = () => screen.getByRole('switch', { name: 'deny fetch_page for discovery' })

    fireEvent.click(group())
    await waitFor(() => expect(group()).toHaveAttribute('aria-checked', 'true'))
    expect(search()).toHaveAttribute('aria-checked', 'true')
    expect(fetch()).toHaveAttribute('aria-checked', 'true')
    let saved = JSON.parse(localStorage.getItem(AGENT_POLICIES_KEY)!)
    expect(saved.discovery.denied_capability_groups).toEqual(['network.web'])
    expect(saved.discovery.denied_tools).toEqual(['fetch_page', 'search_web'])

    // Clearing the group clears its tool switches too.
    fireEvent.click(group())
    await waitFor(() => expect(group()).toHaveAttribute('aria-checked', 'false'))
    expect(search()).toHaveAttribute('aria-checked', 'false')
    expect(fetch()).toHaveAttribute('aria-checked', 'false')

    // A single tool can still be denied on its own.
    fireEvent.click(fetch())
    await waitFor(() => expect(fetch()).toHaveAttribute('aria-checked', 'true'))
    saved = JSON.parse(localStorage.getItem(AGENT_POLICIES_KEY)!)
    expect(saved.discovery.denied_capability_groups).toEqual([])
    expect(saved.discovery.denied_tools).toEqual(['fetch_page'])

    // Another agent role is unaffected.
    fireEvent.change(screen.getByRole('combobox', { name: 'agent role' }), { target: { value: 'knowledge' } })
    expect(screen.getByRole('switch', { name: 'deny network for knowledge' }))
      .toHaveAttribute('aria-checked', 'false')
  })

  it('rolls back when the source refuses a policy edit', async () => {
    const base = createFixtureSource({ delayMs: 0 })
    const failing = {
      ...base,
      putAgentPolicy: () => Promise.reject(new Error('engine said no')),
    }
    render(<ToolsManager size="2x2" source={failing} />)
    await screen.findByText('file_search')
    fireEvent.click(screen.getByRole('button', { name: 'agent permissions' }))

    fireEvent.click(screen.getByRole('switch', { name: 'deny network for discovery' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("couldn't update discovery permissions: engine said no")
    expect(screen.getByRole('switch', { name: 'deny network for discovery' }))
      .toHaveAttribute('aria-checked', 'false')
  })

  it('loads policies from the live source when available', async () => {
    const base = createFixtureSource({ delayMs: 0 })
    const live = withFallback(
      {
        list: base.list,
        setRequireApproval: base.setRequireApproval,
        listAgentPolicies: vi.fn(async () => ({
          recipe: {
            denied_tools: [],
            denied_capability_groups: ['network.web'],
            denied_arguments: [],
          },
        })),
        putAgentPolicy: vi.fn(async () => ({
          denied_tools: [],
          denied_capability_groups: ['network.web'],
          denied_arguments: [],
        })),
      },
      base,
    )
    render(<ToolsManager size="2x2" source={live} />)
    await screen.findByText('live')
    fireEvent.click(screen.getByRole('button', { name: 'agent permissions' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'agent role' }), { target: { value: 'recipe' } })
    expect(screen.getByRole('switch', { name: 'deny network for recipe' }))
      .toHaveAttribute('aria-checked', 'true')
  })
})
