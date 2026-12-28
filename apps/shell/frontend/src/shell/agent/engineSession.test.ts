import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('engineSessionId', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.resetModules()
  })

  it('keeps one session per tab across module reloads', async () => {
    const first = await import('./engineSession')
    const id = first.engineSessionId()
    expect(first.engineSessionId()).toBe(id)
    expect(sessionStorage.getItem('nexus.engine-session')).toBe(id)

    vi.resetModules()
    const reloaded = await import('./engineSession')
    expect(reloaded.engineSessionId()).toBe(id)
  })

  it('gives a fresh tab a fresh session', async () => {
    const a = (await import('./engineSession')).engineSessionId()
    sessionStorage.clear()
    vi.resetModules()
    const b = (await import('./engineSession')).engineSessionId()
    expect(b).not.toBe(a)
  })
})
