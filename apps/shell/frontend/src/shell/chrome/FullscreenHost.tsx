import { getApp } from '@/apps/registry'
import { useDesktop } from '@/wm/desktopStore'
import { useHostSlot } from '../hostNodes'

/**
 * The fullscreen place. The app's own div flies here from its grid cell and back again
 * (see hostNodes); the cell stays reserved meanwhile. The scrim dims the grid behind it.
 */
export function FullscreenHost() {
  const { state, store } = useDesktop()
  const full = state.instances.find((it) => it.mode === 'fullscreen')
  const app = full ? getApp(full.appId) : null

  return (
    <div className="nx-fullscreen" data-open={full ? '' : undefined}>
      <div className="nx-fullscreen-scrim" aria-hidden="true" onClick={() => store.exitFullscreen()} />
      {full && app && (
        <FullPanel
          key={full.id}
          id={full.id}
          glyph={app.glyph}
          label={app.label}
          onMinimize={() => store.minimize(full.appId)}
          onBack={() => store.exitFullscreen()}
        />
      )}
    </div>
  )
}

function FullPanel({
  id,
  glyph,
  label,
  onMinimize,
  onBack,
}: {
  id: string
  glyph: string
  label: string
  onMinimize: () => void
  onBack: () => void
}) {
  const slotRef = useHostSlot(id, 'full')
  return (
    <section className="nx-fullscreen-panel" aria-label={`${label}, fullscreen`}>
      <header className="nx-fullscreen-bar" onDoubleClick={onBack}>
        <span className="nx-fullscreen-title">
          <span className="nx-fullscreen-glyph" aria-hidden="true">{glyph}</span>
          <span>{label}</span>
        </span>
        <div className="nx-fullscreen-actions">
          <button
            type="button"
            className="chip nx-press nx-fullscreen-min"
            aria-label={`minimize ${label}`}
            onClick={onMinimize}
          >
            _
          </button>
          <button type="button" className="nx-fullscreen-back chip nx-press" onClick={onBack} aria-keyshortcuts="Escape">
            <kbd>esc</kbd>back
          </button>
        </div>
      </header>
      {/* The app's div is appended here; React keeps no children of its own inside. */}
      <div className="nx-fullscreen-slot" ref={slotRef} />
    </section>
  )
}
