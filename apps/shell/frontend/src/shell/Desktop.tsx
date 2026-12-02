import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ThemeProvider, useReducedMotion, useTheme } from '@/theme'
import { defaultRosterSource } from '@/internal-apps/agents-manager/frontend/src/roster'
import { DesktopProvider, useDesktop } from '@/wm/desktopStore'
import { AgentProvider, useAgent, type AgentRun } from './agent/agentStore'
import { anchorPoint } from './agent/anchors'
import { RosterSourceProvider } from './agent/rosterContext'
import { subscribeRosterAggregate, type RosterAggregate, type RosterDressing } from './events/bus'
import { createEngineAgentRun } from './agent/engineAgentRun'
import { runCommand } from './agent/runCommand'
import { createSpeechSink, SpeechSinkProvider } from './voice/speechSink'
import { AgentAvatar, AVATAR_SIZE } from './avatar/AgentAvatar'
import { Dock } from './chrome/Dock'
import { FullscreenHost } from './chrome/FullscreenHost'
import { MenuBar } from './chrome/MenuBar'
import { usePushToTalk } from './chrome/MicButton'
import { Spotlight } from './chrome/Spotlight'
import { DotField, type Soul } from './DotField'
import { InstanceHost } from './InstanceHost'
import { createVoiceStore, VoiceProvider } from './voice/voiceStore'
import { WidgetGrid } from './WidgetGrid'

/** The whole screen. Providers first, then the layers back to front. */
export function Desktop() {
  return (
    <ThemeProvider>
      <DesktopProvider>
        <AgentLayer />
      </DesktopProvider>
    </ThemeProvider>
  )
}

/** Connects the agent to the desktop and theme, and owns the dock summon signal. */
function AgentLayer() {
  const { theme, setTheme } = useTheme()
  const { store: desktop } = useDesktop()
  const [dockSummon, setDockSummon] = useState(0)

  // One roster for the whole shell: the orb reads its aggregate and the widget
  // reads its rows, so there is no second socket behind a minimized window.
  const roster = useMemo(() => defaultRosterSource(), [])
  const [aggregate, setAggregate] = useState<RosterAggregate | null>(null)
  useEffect(() => subscribeRosterAggregate(setAggregate), [])
  useEffect(() => roster.start(), [roster])

  const engineUrl = (import.meta.env.VITE_NEXUS_ENGINE_URL ?? 'http://127.0.0.1:8000').replace(/\/$/, '')
  const sink = useMemo(() => createSpeechSink({ baseUrl: engineUrl }), [engineUrl])
  const engineRun = useMemo(() => createEngineAgentRun({ desktop, baseUrl: engineUrl }), [desktop, engineUrl])
  const useEngine = import.meta.env.VITE_NEXUS_ENGINE === '1'

  const run: AgentRun = useCallback(
    (text, agent, meta) =>
      useEngine
        ? engineRun(text, agent, meta)
        : runCommand(text, {
            desktop,
            theme,
            setTheme,
            moveAvatar: agent.setAnchor,
            showDock: () => setDockSummon((n) => n + 1),
          }),
    [useEngine, engineRun, desktop, theme, setTheme],
  )

  return (
    <SpeechSinkProvider sink={sink}>
      <AgentProvider run={run} sink={sink}>
        <RosterSourceProvider source={roster}>
          <DesktopScreen
            sink={sink}
            dockSummon={dockSummon}
            summonDock={() => setDockSummon((n) => n + 1)}
            dressing={aggregate?.dressing ?? 'quiet'}
          />
        </RosterSourceProvider>
      </AgentProvider>
    </SpeechSinkProvider>
  )
}

interface SpotlightState {
  open: boolean
  origin: HTMLElement | null
  /** Set when Spotlight is the voice preview: the transcript to review. */
  voice?: { text: string; id: number }
}

interface DesktopScreenProps {
  sink: ReturnType<typeof createSpeechSink>
  dockSummon: number
  summonDock: () => void
  dressing: RosterDressing
}

function DesktopScreen({ sink, dockSummon, summonDock, dressing }: DesktopScreenProps) {
  const { theme, setTheme } = useTheme()
  const { state: desk, store: desktop } = useDesktop()
  const { state: agentState, store: agent } = useAgent()
  const reduced = useReducedMotion()
  const [spot, setSpot] = useState<SpotlightState>({ open: false, origin: null })

  // The avatar feeds the dot field: its rest spot is where the OS's soul sits.
  const soul = useMemo<Soul>(() => {
    const at = anchorPoint(agentState.anchor, AVATAR_SIZE)
    return { x: at.x + AVATAR_SIZE / 2, y: at.y + AVATAR_SIZE / 2, status: agentState.status }
  }, [agentState.anchor, agentState.status])

  const openSpotlight = useCallback((origin?: HTMLElement | null) => {
    setSpot({ open: true, origin: origin ?? document.querySelector<HTMLElement>('[data-spotlight-origin]') })
  }, [])

  // Voice input: a final transcript opens Spotlight as its preview (Enter sends, Esc cancels).
  const previewId = useRef(0)
  const [voice] = useState(() =>
    createVoiceStore({
      submit: (text) => agent.ask(text, { source: 'voice' }),
      onTranscript: (text) =>
        setSpot({
          open: true,
          origin: document.querySelector<HTMLElement>('[data-mic-origin]'),
          voice: { text, id: ++previewId.current },
        }),
      onListeningChange: (listening) => (listening ? agent.listen() : agent.stopListening()),
      beforeListen: () => sink.stop(),
    }),
  )
  usePushToTalk(voice, !spot.open)

  const closeSpotlight = useCallback(() => {
    // Closing the voice preview without sending is Esc-to-cancel.
    if (voice.getState().phase === 'preview') voice.cancel()
    setSpot((s) => ({ ...s, open: false }))
  }, [voice])
  // #56: a dressed orb points at the roster. First click opens/focuses it;
  // later clicks toggle the documented fullscreen view, returning to its cell.
  const openRoster = useCallback(() => {
    const roster = desk.instances.find((i) => i.appId === 'agents')
    if (!roster) return desktop.open('agents')
    if (roster.mode === 'fullscreen') return desktop.exitFullscreen()
    return desktop.fullscreen('agents')
  }, [desk.instances, desktop])

  // Desktop-wide keys. Layers that handle a key themselves (Spotlight, the dock, the
  // avatar picker) stop it before it reaches here.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()
      if (mod && key === 'k') {
        e.preventDefault()
        if (spot.open) closeSpotlight()
        else openSpotlight()
        return
      }
      if (spot.open) return
      if (e.key === '/' && !mod && !isTyping(e.target)) {
        e.preventDefault()
        openSpotlight()
      } else if (mod && e.key === '.') {
        e.preventDefault()
        summonDock()
      } else if (e.key === 'Escape' && desk.instances.some((i) => i.mode === 'fullscreen' && !i.exiting)) {
        e.preventDefault()
        desktop.exitFullscreen()
      } else if (mod && (key === 'm' || e.key === 'Enter')) {
        const it = desk.instances.find((i) => i.id === desk.focusedId && !i.exiting)
        if (!it) return
        e.preventDefault()
        if (key === 'm') agent.say(desktop.minimize(it.appId))
        else if (it.mode === 'fullscreen') desktop.exitFullscreen()
        else agent.say(desktop.fullscreen(it.appId))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [spot.open, desk, desktop, agent, openSpotlight, closeSpotlight, summonDock])

  return (
    <VoiceProvider store={voice}>
      <div
        className="nx-desktop"
        data-reduced={reduced || undefined}
        data-focus={agentState.anchor === 'center' || undefined}
        data-avatar={agentState.anchor}
      >
        <DotField theme={theme} reduced={reduced} soul={soul} dressing={dressing} />
        <MenuBar onAsk={openSpotlight} onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')} />
        <main className="nx-stage" inert={spot.open || undefined}>
          <WidgetGrid />
        </main>
        <FullscreenHost />
        <InstanceHost />
        <AgentAvatar onOpen={openSpotlight} onRoster={openRoster} dressing={dressing} />
        <Dock suppressed={spot.open} summon={dockSummon} onApps={openSpotlight} />
        <Spotlight
          open={spot.open}
          origin={spot.origin}
          onClose={closeSpotlight}
          voice={spot.voice}
          onVoiceSubmit={(text) => void voice.submit(text)}
        />
      </div>
    </VoiceProvider>
  )
}

function isTyping(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
  )
}
