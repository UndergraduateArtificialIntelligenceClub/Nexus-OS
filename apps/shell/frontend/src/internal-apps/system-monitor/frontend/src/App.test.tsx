import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import { SystemMonitorApp, SystemMonitorView, useReadings, type Readings, type ReadingsFetcher } from './App'
import type { AppMode } from '@/apps/types'

afterEach(() => {
  vi.useRealTimers()
})

/** A fetcher handing out the same reading on every poll (call count via the mock). */
function countingFetcher(reading: () => Omit<Readings, 'gpu'>) {
  return vi.fn(async (): Promise<Readings> => ({ ...reading(), gpu: null }))
}

describe('system monitor', () => {
  it('shows no meters while the backend is missing (never fake system state)', () => {
    for (const size of ['1x1', '2x1'] as const) {
      const { unmount } = render(<SystemMonitorApp instanceId="test" size={size} mode="widget" />)
      expect(screen.getByText(/no telemetry yet/)).toBeInTheDocument()
      expect(screen.queryByRole('group')).toBeNull()
      expect(screen.queryByText(/%/)).toBeNull()
      unmount()
    }
  })

  it('says more when there is room', () => {
    render(<SystemMonitorView size="2x1" readings={null} />)
    expect(screen.getByText(/backend is not connected/)).toBeInTheDocument()
  })

  it('draws real readings as meters, labelled for screen readers', () => {
    render(<SystemMonitorView size="2x1" readings={{ cpu: 40, mem: 70, gpu: 10 }} />)
    expect(screen.getByRole('group', { name: 'CPU 40%, memory 70%, GPU 10%' })).toBeInTheDocument()
    expect(screen.getByText(/cpu/)).toHaveTextContent('[#########.............] 40')
  })

  it('leaves out the gpu meter when the machine has none', () => {
    render(<SystemMonitorView size="1x1" readings={{ cpu: 50, mem: 50, gpu: null }} />)
    expect(screen.getByRole('group', { name: 'CPU 50%, memory 50%' })).toBeInTheDocument()
    expect(screen.queryByText(/gpu/)).toBeNull()
  })
})

describe('useReadings', () => {
  it('polls the native command every 2 seconds while on the desk', async () => {
    vi.useFakeTimers()
    const fetcher = countingFetcher(() => ({ cpu: 10, mem: 30 }))
    const { result } = renderHook(() => useReadings('widget', fetcher))

    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current).toEqual({ cpu: 10, mem: 30, gpu: null })

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(result.current).toEqual({ cpu: 10, mem: 30, gpu: null })
    expect(fetcher.mock.calls.length).toBe(2)
  })

  it('stops polling while minimized and resumes on restore', async () => {
    vi.useFakeTimers()
    const fetcher = countingFetcher(() => ({ cpu: 5, mem: 5 }))
    const { rerender } = renderHook(({ mode }) => useReadings(mode, fetcher), {
      initialProps: { mode: 'widget' as AppMode },
    })

    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const onDesk = fetcher.mock.calls.length
    expect(onDesk).toBe(1)

    rerender({ mode: 'minimized' })
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    expect(fetcher.mock.calls.length).toBe(onDesk)

    rerender({ mode: 'widget' })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(fetcher.mock.calls.length).toBe(onDesk + 1)
  })

  it('falls back to the honest empty state when a read fails', async () => {
    vi.useFakeTimers()
    const fetcher: ReadingsFetcher = async () => {
      throw new Error('ipc refused')
    }
    const { result } = renderHook(() => useReadings('widget', fetcher))

    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current).toBeNull()
  })

  it('never polls without a telemetry source', async () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useReadings('widget', null))

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(result.current).toBeNull()
  })
})
