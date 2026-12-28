import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ENGINE_URL, displayedEngineUrl, engineBaseUrl, setEngineUrl } from './engineConfig'

// The one engine-URL decision: build setting wins, then the Settings-saved
// value, then the local default. Tests stub import.meta.env so precedence is
// proven, not assumed.

afterEach(() => {
  vi.unstubAllEnvs()
  window.localStorage.clear()
})

describe('engineBaseUrl', () => {
  it('defaults to the local engine', () => {
    expect(engineBaseUrl()).toBe(DEFAULT_ENGINE_URL)
    expect(displayedEngineUrl()).toBe(DEFAULT_ENGINE_URL)
  })

  it('uses the saved URL and trims trailing slashes', () => {
    setEngineUrl('http://127.0.0.1:9000/')
    expect(engineBaseUrl()).toBe('http://127.0.0.1:9000')
    expect(displayedEngineUrl()).toBe('http://127.0.0.1:9000')
  })

  it('restores the default when saved empty', () => {
    setEngineUrl('http://127.0.0.1:9000')
    setEngineUrl('   ')
    expect(engineBaseUrl()).toBe(DEFAULT_ENGINE_URL)
    expect(window.localStorage.getItem('nexus.engine-url')).toBeNull()
  })

  it('lets the build setting outrank the saved URL', () => {
    setEngineUrl('http://127.0.0.1:9000')
    vi.stubEnv('VITE_NEXUS_ENGINE_URL', 'http://127.0.0.1:7000')
    expect(engineBaseUrl()).toBe('http://127.0.0.1:7000')
    expect(displayedEngineUrl()).toBe('http://127.0.0.1:7000')
  })
})
