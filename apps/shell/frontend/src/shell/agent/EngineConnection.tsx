import { presentBriefing, type BriefingInboxPayload } from '@/apps/briefingInbox'
import { presentInWidget } from '@/apps/mediaInbox'
import { searchPageFromResponse } from '@/internal-apps/search-results/agentResponse'
import type { WidgetPayload } from '@/types/agentEvents'
import { useEffect, type RefObject } from 'react'
import { useDesktop } from '@/wm/desktopStore'
import { useAgent } from './agentStore'
import { createEngineClient, type EngineClient } from './engineClient'
import { engineSessionId } from './engineSession'
import { applyDesktopCommand, desktopSnapshot } from './liveDesktop'

export function EngineConnection({ handle }: { handle: RefObject<EngineClient | null> }) {
  const { store: agent } = useAgent()
  const { store: desktop } = useDesktop()
  useEffect(() => {
    const engine = createEngineClient({
      sessionId: engineSessionId(),
      onConnectionChange: agent.setOnline,
      onUiCommand: command => applyDesktopCommand(desktop, command),
      onEvent(event) {
        switch (event.type) {
          case 'agent.state':
            agent.engineState(event.data.state)
            break
          case 'run.response': {
            const media = event.data.widgets.find(
              (widget): widget is Extract<WidgetPayload, { kind: 'video' | 'image' | 'article' }> =>
                widget.kind === 'video' || widget.kind === 'image' || widget.kind === 'article',
            )
            if (media) {
              presentInWidget(media, desktop, 'browser')
            }
            if (event.data.widgets.some(widget => widget.kind === 'search')) {
              const page = searchPageFromResponse(event.data)
              desktop.startBrowserSearch(page.query, page)
            }
            const briefing = event.data.widgets.find(
              (widget): widget is BriefingInboxPayload =>
                widget.kind === 'weather' || widget.kind === 'briefing',
            )
            if (briefing) {
              presentBriefing(briefing, desktop)
            }
            agent.say(event.data.speech)
            break
          }
          case 'run.error':
            agent.say({ text: event.data.error.message, error: true })
            break
          case 'run.interrupt': {
            if (!event.run_id) break
            const answer = event.data.kind === 'confirm'
              ? window.confirm(event.data.message) : window.prompt(event.data.message)
            const result = answer === null ? engine.cancel(event.run_id) : engine.resume(event.run_id, answer)
            void result.catch(error => agent.say({ text: String(error), error: true }))
            break
          }
        }
      },
    })
    handle.current = engine
    const publish = () => engine.pushWmState(desktopSnapshot(desktop))
    publish()
    const unsubscribe = desktop.subscribe(publish)
    engine.connect()
    return () => {
      unsubscribe()
      handle.current = null
      engine.close()
    }
  }, [agent, desktop, handle])
  return null
}
