import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useAgent } from '@/shell/agent/agentStore'
import { engineBaseUrl } from '@/shell/engineConfig'
import './music.css'

interface Player {
  connected: boolean
  desktop?: boolean
  playing?: boolean
  title?: string
  artist?: string
  volume?: number
  url?: string
  error?: string
}

const endpoint = (path: string) => engineBaseUrl() + '/api/v1/spotify/' + path

function usePlayer(path: 'status' | 'player', revision = 0) {
  const [player, setPlayer] = useState<Player>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      try {
        const res = await fetch(endpoint(path), { signal: controller.signal, cache: 'no-store' })
        if (!res.ok) throw new Error()
        const data = await res.json()
        if (typeof data.connected !== 'boolean') throw new Error()
        if (!controller.signal.aborted) setPlayer(data)
      } catch {
        if (!controller.signal.aborted) setPlayer({ connected: false, error: 'Engine unavailable' })
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 6000)
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, revision])
  return player
}

async function browse(url: string) {
  if (isTauri()) await openUrl(url)
  else window.open(url, '_blank', 'noopener,noreferrer')
}

export function SpotifySettings() {
  const [revision, setRevision] = useState(0)
  const player = usePlayer('status', revision)
  const [busy, setBusy] = useState(false)
  const [clientId, setClientId] = useState('')
  const [message, setMessage] = useState('')
  const [disconnectFailed, setDisconnectFailed] = useState(false)
  async function connect(disconnect: boolean) {
    setBusy(true)
    setDisconnectFailed(false)
    setMessage('')
    try {
      const response = await fetch(endpoint(disconnect ? 'disconnect' : 'connect'), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: disconnect ? undefined : JSON.stringify({ client_id: clientId.trim() }),
      })
      if (!response.ok) throw new Error()
      if (disconnect) {
        setRevision(current => current + 1)
        setMessage('Disconnected')
        return
      }
      const { url } = await response.json()
      if (!url.startsWith('https://accounts.spotify.com/authorize?')) throw new Error()
      await browse(url)
      setMessage('Finish signing in through your browser.')
    } catch {
      if (disconnect) setDisconnectFailed(true)
      else setMessage('Check your client ID and local engine, then try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="music-settings">
      {player?.connected ? (
        <><span>Connected for this engine session</span>
          <button disabled={busy} onClick={() => void connect(true)}>Disconnect</button>
          {disconnectFailed && <span role="alert">Could not disconnect. Check the engine and retry.</span>}</>
      ) : (
        <>
          <span>Register this redirect in your Spotify app</span>
          <code>http://127.0.0.1:8000/api/v1/spotify/callback</code>
          <input aria-label="Spotify client ID" placeholder="Spotify client ID" value={clientId}
            onChange={event => setClientId(event.target.value)} />
          <button disabled={busy || !/^[a-zA-Z0-9]{32}$/.test(clientId.trim())}
            onClick={() => void connect(false)}>Connect Spotify</button>
          <span role="status">{message || player?.error || 'Premium only. On Windows, use Music without connecting for desktop controls.'}</span>
        </>
      )}
    </div>
  )
}

export function MusicApp() {
  const player = usePlayer('player')
  const { store } = useAgent()
  const [query, setQuery] = useState('')
  const send = (text: string) => void store.ask(text)
  const desktop = player?.desktop && !player.connected
  const control = (action: string) => send(desktop ? 'desktop media ' + action : action + ' spotify')
  return (
    <section className="music-card" aria-label="Spotify player">
      <small>SPOTIFY · {player?.playing ? 'NOW PLAYING' : player?.title ? 'PAUSED' : 'MUSIC'}</small>
      {!player || player.error || (!player.connected && !desktop) ? (
        <p role="status">{!player ? 'Checking playback…' : player.error || 'Connect Spotify in Settings to start listening.'}</p>
      ) : (
        <>
          {desktop ? (
            <div className="music-info">
              <strong>Desktop controls</strong>
              <span>Start a song in Spotify. Keys control the active media app and system volume.</span>
              <button onClick={() => send('open spotify')}>Open Spotify ↗</button>
            </div>
          ) : (
          <div className="music-info">
            <strong>{player.title || 'Start playback on a Spotify device'}</strong>
            <span>{player.artist}</span>
            {player.url?.startsWith('https://open.spotify.com/') &&
              <button onClick={() => void browse(player.url!)}>Open in Spotify ↗</button>}
          </div>
          )}
          <div className="music-buttons">
            <button aria-label="Volume down" onClick={() => control('volume down')}>−</button>
            <button aria-label="Previous track" onClick={() => control('previous')}>⏮</button>
            <button className="music-play" onClick={() => control(desktop ? 'toggle' : player.playing ? 'pause' : 'play')}>
              {desktop ? 'Play / Pause' : player.playing ? 'Pause' : 'Play'}
            </button>
            <button aria-label="Next track" onClick={() => control('next')}>⏭</button>
            <button aria-label="Volume up" onClick={() => control('volume up')}>+</button>
          </div>
          {player.volume != null && <span>Volume {player.volume}%</span>}
          <form onSubmit={event => {
            event.preventDefault()
            if (query.trim()) send(desktop ? 'spotify search ' + query.trim() : 'play track named ' + query.trim() + ' on spotify')
          }}>
            <input placeholder="Song or artist" aria-label="Spotify search" maxLength={200}
              value={query} onChange={event => setQuery(event.target.value)} />
            <button disabled={!query.trim()}>{desktop ? 'Search' : 'Search & play'}</button>
          </form>
        </>
      )}
    </section>
  )
}
