import { expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ToolsManager } from './App'
import { EMPTY_AGENT_POLICY, createFixtureSource, engineSource, withFallback } from './source'

it('falls back to the built-in tools and policies when the engine is down (#61)', async () => {
  const down = vi.fn(() => Promise.reject(new Error('engine down')))
  const source = withFallback(
    engineSource({ listTools: down, setToolApproval: down, listAgentPolicies: down, putAgentPolicy: down }),
    createFixtureSource({ delayMs: 0, storage: null }),
  )
  render(<ToolsManager size="2x2" source={source} />)
  expect(await screen.findByText(/offline · fixture/)).toBeTruthy()
  const next = { ...EMPTY_AGENT_POLICY, denied_tools: ['search_web'] }
  expect(await source.putAgentPolicy!('discovery', next)).toEqual(next)
})
