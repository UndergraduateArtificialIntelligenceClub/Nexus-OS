import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpotlightVoice } from './SpotlightVoice'

afterEach(() => vi.unstubAllGlobals())

it('submits one final transcript and releases recognition on close', () => {
  const abort = vi.fn()
  const submit = vi.fn()
  class Speech {
    onresult: ((event: unknown) => void) | null = null
    abort = abort
    start() {
      for (const isFinal of [false, true, true]) {
        this.onresult?.({ results: [{ isFinal, 0: { transcript: ' tidy desktop ' } }] })
      }
    }
  }
  vi.stubGlobal('SpeechRecognition', Speech)
  const { unmount } = render(<SpotlightVoice submit={submit} />)
  fireEvent.click(screen.getByRole('button', { name: 'Speak request' }))
  expect(submit).toHaveBeenCalledExactlyOnceWith('tidy desktop')
  unmount()
  expect(abort).toHaveBeenCalledOnce()
})
