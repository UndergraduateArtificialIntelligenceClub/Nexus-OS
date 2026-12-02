import { useEffect, useRef, useState } from 'react'

// Chromium and WebKit expose different constructor names for Web Speech.
interface Recognition {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  abort(): void
}
type VoiceWindow = Window & {
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
}

export function SpotlightVoice({ submit }: { submit: (text: string) => void }) {
  const active = useRef<Recognition | null>(null)
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const browser = window as VoiceWindow
  const Recognizer = browser.SpeechRecognition ?? browser.webkitSpeechRecognition

  useEffect(() => () => {
    const recognition = active.current
    if (recognition) {
      recognition.onresult = recognition.onerror = recognition.onend = null
      recognition.abort()
    }
  }, [])

  if (!Recognizer) return null
  function toggle() {
    if (active.current) {
      active.current.abort()
      return
    }
    if (!Recognizer) return
    const recognition = new Recognizer()
    active.current = recognition
    recognition.lang = navigator.language
    recognition.continuous = false
    recognition.interimResults = false
    recognition.onresult = event => {
      const result = event.results[0]
      const text = result?.[0]?.transcript.trim()
      if (result?.isFinal && text) {
        recognition.onresult = null
        submit(text)
      }
    }
    recognition.onerror = event => {
      if (event.error !== 'aborted') setError(`Voice input: ${event.error}`)
    }
    recognition.onend = () => {
      active.current = null
      setListening(false)
    }
    setError('')
    try {
      recognition.start()
      setListening(true)
    } catch {
      active.current = null
      setError('Microphone unavailable.')
    }
  }

  return <>
    <button type="button" className="nx-menubar-btn" aria-pressed={listening} onClick={toggle}>
      {listening ? 'Stop listening' : 'Speak request'}
    </button>
    {error && <span role="alert">{error}</span>}
  </>
}
