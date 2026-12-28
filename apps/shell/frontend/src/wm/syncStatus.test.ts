import { describe, expect, it, vi } from 'vitest'
import { setSyncStatus, subscribeSyncStatus, syncStatus } from './syncStatus'

// The sync-status store: the workspace sync reports, Settings reads.

describe('syncStatus', () => {
  it('notifies subscribers on changes and stops after unsubscribing', () => {
    const listener = vi.fn()
    const stop = subscribeSyncStatus(listener)

    setSyncStatus('pending')
    expect(syncStatus()).toBe('pending')
    expect(listener).toHaveBeenCalledTimes(1)

    stop()
    setSyncStatus('synced')
    expect(syncStatus()).toBe('synced')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when the status does not change', () => {
    const listener = vi.fn()
    const stop = subscribeSyncStatus(listener)
    setSyncStatus('offline')
    setSyncStatus('offline')
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    setSyncStatus('idle')
  })
})
