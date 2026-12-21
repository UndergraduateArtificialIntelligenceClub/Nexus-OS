import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import {
  Input,
  Kbd,
  Radio,
  RadioGroup,
  Select,
  SettingsRow,
  SettingsSection,
  SettingsTemplate,
  Switch,
  useDesktopCommands,
  useDesktopInstances,
  type SelectOption,
} from '@/ui'
import { useTheme, type MotionChoice, type ThemeChoice } from '@/theme'
import { useAgent } from '@/shell/agent/agentStore'
import {
  createEngineClient,
  EngineError,
  type EngineSettingsPatch,
  type EngineSettingsView,
} from '@/shell/agent/engineClient'
import { displayedEngineUrl, setEngineUrl } from '@/shell/engineConfig'
import {
  addSharedSpace,
  getSharedSpaces,
  grantSpaceAccess,
  removeSharedSpace,
  setSharedFolder,
  subscribeSharedSpaces,
  syncSpacesFromEngine,
} from '@/shell/sharedSpaces'
import { subscribeSyncStatus, syncStatus } from '@/wm/syncStatus'
import type { SyncStatus } from '@/wm/workspacePersistence'
import {
  GRID_DENSITIES,
  gridDensity,
  gridLabel,
  setGridDensity,
  sizeDims,
  subscribeGridDensity,
  type GridDensity,
} from '@/wm/layout'
import { defaultStorage, estimateUsage } from '@/storage'
import type { AppProps } from '@/apps/types'
import { useSpeechSink } from '@/shell/voice/speechSink'
import {
  createKeybindings,
  comboLabel,
  IS_MAC,
  MOD_LABEL,
  type KeybindingAction,
} from '@/keybindings'
import { SpotifySettings } from '@/internal-apps/music/App'
import './settings.css'

// Settings: the switches the user can actually turn, and honest readouts for
// everything that is decided elsewhere. Appearance is local; AI Engine and Web
// Retrieval read and write the engine's real configuration through
// GET/PUT /api/v1/settings (values go missing with the engine, and the rows
// say so). Every row must be a real switch or an honest readout — never
// decoration.

const THEMES: Array<{ id: ThemeChoice; label: string }> = [
  { id: 'light', label: 'paper' },
  { id: 'dark', label: 'ink' },
  { id: 'system', label: 'system' },
]

const MOTIONS: Array<{ id: MotionChoice; label: string }> = [
  { id: 'system', label: 'system' },
  { id: 'reduced', label: 'reduced' },
  { id: 'full', label: 'full' },
]

const PROVIDER_DEFAULTS: Record<string, { label: string; baseUrl: string; model: string }> = {
  none: { label: 'none (local NLU + deterministic)', baseUrl: '', model: 'local-nlu' },
  ollama: { label: 'ollama (local)', baseUrl: 'http://127.0.0.1:11434', model: 'llama3.1:8b' },
  lmstudio: { label: 'lm studio (local)', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model' },
  llamacpp: { label: 'llama.cpp server (local)', baseUrl: 'http://127.0.0.1:8080/v1', model: 'local-model' },
  vllm: { label: 'vllm (local)', baseUrl: 'http://127.0.0.1:8001/v1', model: 'default' },
  openai: { label: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  anthropic: { label: 'anthropic (claude)', baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-haiku-latest' },
  gemini: { label: 'google gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  openrouter: { label: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  groq: { label: 'groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  deepseek: { label: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  mistral: { label: 'mistral', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
  together: { label: 'together ai', baseUrl: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  xai: { label: 'xai (grok)', baseUrl: 'https://api.x.ai/v1', model: 'grok-3-mini' },
  custom: { label: 'custom openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', model: 'default' },
}

const PROVIDERS: SelectOption[] = Object.entries(PROVIDER_DEFAULTS).map(([value, spec]) => ({
  value,
  label: spec.label,
}))

const SEARCH_PROVIDERS: SelectOption[] = [
  { value: 'duckduckgo', label: 'duckduckgo' },
  { value: 'duckduckgo-google', label: 'duckduckgo → google fallback' },
  { value: 'google-duckduckgo', label: 'google → duckduckgo fallback' },
  { value: 'google', label: 'google live' },
]

const RETRIEVAL_MODES: SelectOption[] = [
  { value: 'live', label: 'live web' },
  { value: 'fixtures', label: 'mock (fixtures)' },
]

const KEYS: Array<[keys: string, does: string]> = [
  ['⌘K', 'spotlight'],
  ['⌘M', 'minimize focused'],
  ['⌘↵', 'fullscreen focused'],
  ['esc', 'leave fullscreen'],
  ['⌘.', 'summon the dock'],
]

const SYNC_TEXT: Record<SyncStatus, string> = {
  idle: 'local only',
  synced: 'synced',
  pending: 'saving…',
  offline: 'engine offline — saved locally',
}

const isChoice = (v: string): v is ThemeChoice => THEMES.some((t) => t.id === v)
const isMotion = (v: string): v is MotionChoice => MOTIONS.some((m) => m.id === v)

function bytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** One engine-settings conversation: load once, apply patches, report errors. */
interface EngineSettingsState {
  view: EngineSettingsView | null
  offline: boolean
  put: (patch: EngineSettingsPatch) => Promise<string | null>
}

function useEngineSettings(enabled: boolean): EngineSettingsState {
  const [client] = useState(() => createEngineClient())
  const [view, setView] = useState<EngineSettingsView | null>(null)
  const [offline, setOffline] = useState(false)
  const { state } = useAgent()

  const refresh = useCallback(async () => {
    try {
      const next = await client.getSettings()
      setView(next)
      syncSpacesFromEngine(next.artifact_root, next.approved_roots)
      setOffline(false)
    } catch {
      setView(null)
      setOffline(true)
    }
  }, [client])
  useEffect(() => {
    if (enabled) void refresh()
  }, [enabled, refresh])
  // The one-shot GET went stale whenever the engine started after the widget:
  // re-read when the live session flips online.
  const online = state.online
  useEffect(() => {
    if (enabled && online) void refresh()
  }, [enabled, online, refresh])

  const put = useCallback(
    async (patch: EngineSettingsPatch) => {
      try {
        const next = await client.putSettings(patch)
        setView(next)
        syncSpacesFromEngine(next.artifact_root, next.approved_roots)
        setOffline(false)
        return null
      } catch (error) {
        if (error instanceof EngineError) return error.error.message
        setOffline(true)
        setView(null)
        return 'engine unreachable'
      }
    },
    [client],
  )

  return { view, offline, put }
}

/** A text field that commits on Enter or blur, and clears after saving a secret. */
function CommitInput(props: {
  label: string
  initial: string
  onCommit: (value: string) => Promise<unknown>
  secret?: boolean
  listId?: string
  className?: string
}) {
  const [draft, setDraft] = useState(props.initial)
  useEffect(() => setDraft(props.initial), [props.initial])
  const commit = async () => {
    if (draft === props.initial) return
    await props.onCommit(draft)
    if (props.secret) setDraft('')
  }
  return (
    <Input
      aria-label={props.label}
      type={props.secret ? 'password' : 'text'}
      list={props.listId}
      className={props.className}
      value={draft}
      placeholder={props.initial || 'not set'}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          void commit()
        }
      }}
    />
  )
}

export function SettingsApp({ size, mode }: AppProps) {
  const { choice, setTheme, motion, setMotion } = useTheme()
  const commands = useDesktopCommands()
  const { w, h } = sizeDims(size)
  // Fullscreen or any expanded footprint shows the full sections.
  const wide = w > 1 || h > 1 || mode === 'fullscreen'
  // Only the wide layout shows the engine sections, so only it talks to one.
  const engine = useEngineSettings(wide)
  const { sink, state: voiceState } = useSpeechSink()

  const themes = (
    <RadioGroup label="theme" value={choice} onChange={(v) => isChoice(v) && setTheme(v)} className="w-settings-themes">
      {THEMES.map((t) => (
        <Radio key={t.id} value={t.id} label={t.label} />
      ))}
    </RadioGroup>
  )

  // 1x1: just the theme — the one switch that matters — plus a link to expand.
  if (!wide) {
    return (
      <SettingsTemplate>
        <SettingsSection title="theme">
          {themes}
          <button
            type="button"
            className="chip w-settings-expand"
            onClick={() => commands.fullscreen('settings')}
          >
            all settings…
          </button>
        </SettingsSection>
      </SettingsTemplate>
    )
  }

  return (
    <SettingsTemplate>
      <SettingsSection title="appearance">
        <SettingsRow label="theme" hint="system follows your OS">
          {themes}
        </SettingsRow>
        <SettingsRow label="reduced motion" hint="system follows your OS setting; reduced or full overrides it">
          <RadioGroup
            label="reduced motion"
            value={motion}
            onChange={(v) => isMotion(v) && setMotion(v)}
            className="w-settings-themes"
          >
            {MOTIONS.map((m) => (
              <Radio key={m.id} value={m.id} label={m.label} />
            ))}
          </RadioGroup>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="voice">
        <SettingsRow label="speak replies" hint="replies stay in the bubble when off">
          <Switch
            checked={!voiceState.muted}
            onChange={(on) => sink.setMuted(!on)}
            label="speak replies"
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Spotify">
        <SpotifySettings />
      </SettingsSection>
      <EngineSection engine={engine} />
      <RetrievalSection engine={engine} />
      <StorageSection engine={engine} />

      <SettingsSection title="keys">
        {KEYS.map(([keys, does]) => (
          <SettingsRow key={keys} label={does}>
            <Kbd>{keys}</Kbd>
          </SettingsRow>
        ))}
      </SettingsSection>
      <KeyboardSection />
    </SettingsTemplate>
  )
}

/** AI Engine: live connection status plus OpenCode-style model-agnostic config. */
function EngineSection({ engine }: { engine: EngineSettingsState }) {
  const { state } = useAgent()
  const [client] = useState(() => createEngineClient())
  const [error, setError] = useState<string | null>(null)
  const [discovered, setDiscovered] = useState<string[]>([])
  const [discovering, setDiscovering] = useState(false)
  const view = engine.view
  const put = async (patch: EngineSettingsPatch) => setError(await engine.put(patch))

  const switchProvider = async (nextProvider: string) => {
    const spec = PROVIDER_DEFAULTS[nextProvider]
    const patch: EngineSettingsPatch = { model_provider: nextProvider }
    if (spec && nextProvider !== 'none') {
      if (spec.baseUrl) patch.model_base_url = spec.baseUrl
      if (spec.model) patch.model_name = spec.model
    }
    setDiscovered([])
    await put(patch)
  }

  const discover = async () => {
    if (!view || view.model_provider === 'none') return
    setDiscovering(true)
    try {
      const models = await client.discoverModels(view.model_provider, view.model_base_url)
      setDiscovered(models)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'could not discover models')
    } finally {
      setDiscovering(false)
    }
  }

  return (
    <SettingsSection title="ai engine">
      <SettingsRow
        label="connection"
        hint={state.online ? 'the engine session is live' : 'no engine session — typed requests run locally'}
      >
        <span className="w-settings-state" data-on={state.online || undefined}>
          {state.online ? 'connected' : 'offline'}
        </span>
      </SettingsRow>
      <SettingsRow label="endpoint" hint="applies on reload">
        <CommitInput
          label="engine endpoint url"
          className="w-settings-field"
          initial={displayedEngineUrl()}
          onCommit={(url) => {
            setEngineUrl(url)
            return Promise.resolve()
          }}
        />
      </SettingsRow>
      {view ? (
        <>
          <SettingsRow
            label="provider"
            hint={
              view.model_provider === 'none'
                ? 'local NLU decision model handles commands offline'
                : view.model_available
                  ? 'hybrid: local NLU fast-path + model reasoning'
                  : 'provider set but unavailable — runs fall back to local NLU'
            }
          >
            <Select
              label="model provider"
              value={view.model_provider}
              options={PROVIDERS}
              onChange={(v) => void switchProvider(v)}
            />
          </SettingsRow>
          <SettingsRow label="model" hint={discovered.length ? `${discovered.length} models discovered` : 'any local or hosted model id'}>
            <span className="w-settings-inline">
              <CommitInput
                label="model name"
                className="w-settings-field"
                listId="nx-discovered-models"
                initial={view.model_name}
                onCommit={(name) => put({ model_name: name })}
              />
              {view.model_provider !== 'none' && (
                <button type="button" className="chip" disabled={discovering} onClick={() => void discover()}>
                  {discovering ? 'checking…' : 'discover'}
                </button>
              )}
              {discovered.length > 0 && (
                <datalist id="nx-discovered-models">
                  {discovered.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              )}
            </span>
          </SettingsRow>
          <SettingsRow label="model url">
            <CommitInput label="model base url" className="w-settings-field" initial={view.model_base_url} onCommit={(url) => put({ model_base_url: url })} />
          </SettingsRow>
          <SettingsRow label="api key" hint={view.has_model_api_key ? 'saved' : 'hosted providers need one; local servers optional'}>
            <CommitInput label="model api key" className="w-settings-field" secret initial="" onCommit={(key) => put({ model_api_key: key })} />
          </SettingsRow>
        </>
      ) : (
        <SettingsRow label="engine" hint="start the engine to inspect its settings">
          —
        </SettingsRow>
      )}
      {error && (
        <SettingsRow label="error" hint={error}>
          —
        </SettingsRow>
      )}
    </SettingsSection>
  )
}

/** Web Retrieval: which provider answers searches, and the bearer that guards them. */
function RetrievalSection({ engine }: { engine: EngineSettingsState }) {
  const [error, setError] = useState<string | null>(null)
  const view = engine.view
  const put = async (patch: EngineSettingsPatch): Promise<string | null> => {
    const err = await engine.put(patch)
    setError(err)
    return err
  }

  return (
    <SettingsSection title="web retrieval">
      {view ? (
        <>
          <SettingsRow label="source" hint="mock serves bundled fixtures; live queries the real web">
            <Select
              label="retrieval source"
              value={view.retrieval_mode}
              options={RETRIEVAL_MODES}
              onChange={(v) => void put({ retrieval_mode: v as EngineSettingsPatch['retrieval_mode'] })}
            />
          </SettingsRow>
          <SettingsRow label="search provider" hint={view.google_live_enabled ? 'google live is enabled' : 'google live is disabled pending authorized access'}>
            <Select
              label="search provider"
              value={view.search_provider}
              options={SEARCH_PROVIDERS}
              onChange={(v) => void put({ search_provider: v as EngineSettingsPatch['search_provider'] })}
            />
          </SettingsRow>
          <SettingsRow label="api token" hint={view.has_retrieval_token ? 'saved — guards the web endpoints' : 'unset — the web http api stays disabled'}>
            <CommitInput
              label="retrieval api token"
              className="w-settings-field"
              secret
              initial=""
              onCommit={async (token) => {
                const err = await put({ retrieval_api_token: token })
                if (!err && isTauri()) await invoke('set_retrieval_token', { token })
                return err
              }}
            />
          </SettingsRow>
        </>
      ) : (
        <SettingsRow
          label="retrieval"
          hint={engine.offline ? 'engine offline — start it to change retrieval settings' : 'loading…'}
        >
          —
        </SettingsRow>
      )}
      {error && (
        <SettingsRow label="error" hint={error}>
          —
        </SettingsRow>
      )}
    </SettingsSection>
  )
}

/** The native folder picker (desktop only); null elsewhere. */
async function pickFolder(title = 'Choose the shared Nexus folder'): Promise<string | null> {
  if (!isTauri()) return null
  const { open } = await import('@tauri-apps/plugin-dialog')
  const picked = await open({ directory: true, multiple: false, title })
  return typeof picked === 'string' ? picked : null
}

/** Desk & Storage: what is open, what the shell stored, and how syncing stands. */
function StorageSection({ engine }: { engine: EngineSettingsState }) {
  const instances = useDesktopInstances()
  const status = useSyncExternalStore(subscribeSyncStatus, syncStatus)
  const density = useSyncExternalStore(subscribeGridDensity, gridDensity)
  const localSpaces = useSyncExternalStore(subscribeSharedSpaces, getSharedSpaces)
  const [usage, setUsage] = useState<number | null>(null)
  const [storage] = useState(defaultStorage)
  const [folderDraft, setFolderDraft] = useState('')
  const [spaceDraft, setSpaceDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [spaceBusy, setSpaceBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const view = engine.view
  const primaryFolder = view?.artifact_root ?? localSpaces.sharedFolder ?? '~/.nexus/artifacts'
  const extraSpaces = localSpaces.spaces

  useEffect(() => {
    let alive = true
    estimateUsage(storage)
      .then((n) => alive && setUsage(n))
      .catch(() => alive && setUsage(null))
    return () => {
      alive = false
    }
  }, [storage])

  // Follow the engine when the artifact root changes from somewhere else.
  useEffect(() => setFolderDraft(''), [view?.artifact_root])

  const applyPrimaryFolder = async (next: string) => {
    const clean = next.trim()
    if (!clean) return
    if (view && clean === view.artifact_root) {
      setFolderDraft('')
      return
    }
    await grantSpaceAccess(clean)
    setSharedFolder(clean)
    if (view) setError(await engine.put({ artifact_root: clean }))
    else setError(null)
    setFolderDraft('')
  }

  const chooseFolder = async () => {
    await applyPrimaryFolder(folderDraft)
  }

  const browse = async () => {
    setBusy(true)
    try {
      const picked = await pickFolder('Choose the shared Nexus folder')
      if (!picked) return
      await applyPrimaryFolder(picked)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const addSpace = async (path: string) => {
    const clean = path.trim()
    if (!clean) return
    await grantSpaceAccess(clean)
    const updated = addSharedSpace(clean)
    setSpaceDraft('')
    if (view) {
      const roots = updated.sharedFolder ? [updated.sharedFolder, ...updated.spaces] : updated.spaces
      setError(await engine.put({ approved_roots: roots }))
    } else {
      setError(null)
    }
  }

  const browseSpace = async () => {
    setSpaceBusy(true)
    try {
      const picked = await pickFolder('Add a shared space folder')
      if (!picked) return
      await addSpace(picked)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSpaceBusy(false)
    }
  }

  const removeSpace = async (path: string) => {
    const updated = removeSharedSpace(path)
    if (view) {
      const roots = updated.sharedFolder ? [updated.sharedFolder, ...updated.spaces] : updated.spaces
      setError(await engine.put({ approved_roots: roots }))
    } else {
      setError(null)
    }
  }

  return (
    <SettingsSection title="desk & storage">
      <SettingsRow label="widgets open">{instances.length}</SettingsRow>
      <SettingsRow label="grid" hint="roomy = bigger widgets; dense = more, smaller widgets. Repacks on change.">
        <span className="w-settings-inline">
          <Select
            label="grid density"
            value={density}
            options={GRID_DENSITIES.map((g) => ({ value: g.id, label: g.label }))}
            onChange={(v) => setGridDensity(v as GridDensity)}
          />
          <span className="w-settings-state">{gridLabel()}</span>
        </span>
      </SettingsRow>
      <SettingsRow label="app storage" hint="keys and values the shell's apps saved">
        {usage === null ? '—' : bytes(usage)}
      </SettingsRow>
      <SettingsRow label="database" hint="the desk's layout, mirrored to the engine's sqlite">
        <span className="w-settings-state" data-on={status === 'synced' || undefined}>
          {SYNC_TEXT[status]}
        </span>
      </SettingsRow>
      <SettingsRow
        label="shared folder"
        hint="primary dedicated workspace; opens as ⬡ in the files widget"
      >
        <span className="w-settings-inline">
          <input
            aria-label="artifact root path"
            type="text"
            className="nx-input w-settings-field"
            placeholder={primaryFolder}
            value={folderDraft}
            onChange={(e) => setFolderDraft(e.target.value)}
            onBlur={() => void chooseFolder()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void chooseFolder()
              }
            }}
          />
          {isTauri() && (
            <button type="button" className="chip" disabled={busy} onClick={() => void browse()}>
              {busy ? 'choosing…' : 'choose folder…'}
            </button>
          )}
        </span>
      </SettingsRow>
      <SettingsRow
        label="shared spaces"
        hint="extra dedicated folders accessible in files and by the agent"
      >
        <div className="w-settings-spaces">
          <span className="w-settings-inline">
            <input
              aria-label="add shared space path"
              type="text"
              className="nx-input w-settings-field"
              placeholder="path to a shared space…"
              value={spaceDraft}
              onChange={(e) => setSpaceDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void addSpace(spaceDraft)
                }
              }}
            />
            <button type="button" className="chip" onClick={() => void addSpace(spaceDraft)}>
              add
            </button>
            {isTauri() && (
              <button type="button" className="chip" disabled={spaceBusy} onClick={() => void browseSpace()}>
                {spaceBusy ? 'choosing…' : 'add folder…'}
              </button>
            )}
          </span>
          {extraSpaces.length > 0 && (
            <ul className="w-settings-space-list" aria-label="configured shared spaces">
              {extraSpaces.map((space) => (
                <li key={space} className="w-settings-space-item">
                  <span className="w-settings-space-path" title={space}>{space}</span>
                  <button
                    type="button"
                    className="w-settings-space-remove"
                    aria-label={`remove space ${space}`}
                    onClick={() => void removeSpace(space)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </SettingsRow>
      {error && (
        <SettingsRow label="error" hint={error}>
          —
        </SettingsRow>
      )}
    </SettingsSection>
  )
}

/** Keyboard bindings editor: every tiling/focus/workspace/system action, user-rebindable. */
function KeyboardSection() {
  const [kb] = useState(() => createKeybindings())
  const [capturing, setCapturing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const startCapture = (id: string) => {
    setError(null)
    setCapturing(id)
  }
  const cancelCapture = () => setCapturing(null)

  useEffect(() => {
    if (!capturing) return undefined
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCapturing(null)
        return
      }
      const combo = kb.comboFromEvent(e)
      if (!combo) return
      e.preventDefault()
      const conflict = kb.bind(capturing, combo)
      setError(conflict ?? null)
      setCapturing(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [capturing, kb])

  const byCategory = Object.values(kb.actions).reduce<Record<string, KeybindingAction[]>>(
    (acc, a) => {
      ;(acc[a.category] ??= []).push(a)
      return acc
    },
    {}
  )

  const categoryLabels: Record<string, string> = {
    workspace: 'Workspaces (multi-desktop)',
    window: 'Window focus',
    tiling: 'Tiling & layout',
    system: 'System',
  }

  const resetAction = (id: string) => {
    kb.reset(id)
    setError(null)
  }

  return (
    <SettingsSection title="keyboard bindings">
      <p className="w-settings-hint">
        Click a chord to capture a new one. {`${MOD_LABEL} `}is{' '}
        {IS_MAC ? '⌘ (Command)' : 'Ctrl'} on this machine. Conflicts are rejected and changes save
        automatically.
      </p>
      {Object.entries(byCategory).map(([category, actions]) => (
        <SettingsSection key={category} title={categoryLabels[category] ?? category}>
          {actions.sort((a, b) => a.label.localeCompare(b.label)).map((action) => {
            const current = kb.comboFor(action.id)
            const isDefault = JSON.stringify(current) === JSON.stringify(action.default)
            const isCapturing = capturing === action.id
            return (
              <SettingsRow
                key={action.id}
                label={action.label}
                hint={action.description}
                className="w-settings-keyrow"
              >
                <div className="w-settings-key-controls">
                  {isCapturing ? (
                    <span className="w-settings-capture">Press a key… (Esc to cancel)</span>
                  ) : (
                    <button
                      type="button"
                      className="nx-press w-settings-change-key"
                      onClick={() => startCapture(action.id)}
                      aria-label={`change binding for ${action.label}`}
                    >
                      <Kbd>{comboLabel(current)}</Kbd>
                    </button>
                  )}
                  {!isDefault && (
                    <button
                      type="button"
                      className="nx-press w-settings-reset-key"
                      onClick={() => resetAction(action.id)}
                      aria-label={`reset ${action.label} to default`}
                    >
                      reset
                    </button>
                  )}
                  {error && capturing === action.id && (
                    <span className="w-settings-key-error">{error}</span>
                  )}
                </div>
              </SettingsRow>
            )
          })}
        </SettingsSection>
      ))}
    </SettingsSection>
  )
}
