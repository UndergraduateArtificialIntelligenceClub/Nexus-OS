import { convertFileSrc, isTauri } from '@tauri-apps/api/core'
import { homeDir, join } from '@tauri-apps/api/path'
import { readDir, readTextFile, stat } from '@tauri-apps/plugin-fs'
import { openPath } from '@tauri-apps/plugin-opener'
import { engineBaseUrl } from '@/shell/engineConfig'
import { getSharedSpaces, grantSpaceAccess, syncSpacesFromEngine } from '@/shell/sharedSpaces'
import bundleZip from './__fixtures__/bundle.zip?url'
import clipMp4 from './__fixtures__/clip.mp4?url'
import colors from './__fixtures__/design/colors.md?raw'
import dotPng from './__fixtures__/dot.png?url'
import code from './__fixtures__/hello.ts?raw'
import notes from './__fixtures__/notes.txt?raw'
import readme from './__fixtures__/readme.md?raw'
import specPdf from './__fixtures__/spec.pdf?url'
import toneWav from './__fixtures__/tone.wav?url'

// The files data seam. Inside Tauri it reads the real home directory and the
// engine's artifact root through plugin-fs, serving media through the asset
// protocol. In a browser it serves bundled fixture trees, so the widget and
// its tests work without the desktop.

export interface FileEntry {
  name: string
  /** Absolute path in Tauri; a fixture path in the browser. */
  path: string
  isDir: boolean
  size?: number
  /** Milliseconds since the epoch, when the platform reports it. */
  modified?: number
}

/** One top location the breadcrumb bar can jump to. */
export interface FileRoot {
  /** Stable id ('home' | 'artifacts'). */
  readonly id: string
  /** Short name for the root in breadcrumbs, e.g. `~ (Home)`. */
  readonly label: string
  home(): Promise<string>
}

export interface FileSource {
  readonly kind: 'tauri' | 'fixture'
  /** The locations a user can move between; the first one opens by default. */
  roots(): readonly FileRoot[]
  /** Whether the platform can hand a file to its default app. */
  readonly canOpen: boolean
  readDir(path: string): Promise<FileEntry[]>
  readText(path: string): Promise<string>
  /** A URL the webview can load (asset protocol or an inline data URI). */
  assetUrl(path: string): string
  openPath(path: string): Promise<void>
}

// --- Tauri: the real home folder and the engine's artifacts ---

/** `~`-prefixed engine paths resolve against the user's home directory. */
function expandTilde(path: string, home: string): string {
  if (path === '~') return home
  if (path.startsWith('~/') || path.startsWith('~\\')) return home + path.slice(1)
  return path
}

/**
 * The artifacts root: what the engine reports (`GET /api/v1/settings`,
 * including a user-chosen shared folder), falling back to the packaged
 * default `~/.nexus/artifacts` when the engine is offline.
 */
async function artifactsHome(): Promise<string> {
  const home = await homeDir()
  try {
    const response = await fetch(`${engineBaseUrl()}/api/v1/settings`)
    if (response.ok) {
      const body = (await response.json()) as {
        settings?: { artifact_root?: string; approved_roots?: string[] }
      }
      const root = body.settings?.artifact_root
      const approved = body.settings?.approved_roots ?? []
      if (root) {
        const resolved = expandTilde(root, home)
        syncSpacesFromEngine(resolved, approved.map((r) => expandTilde(r, home)))
        await grantSpaceAccess(resolved)
        return resolved
      }
    }
  } catch {
    // Engine offline: fall back to the locally saved shared folder or default root.
  }
  const saved = getSharedSpaces().sharedFolder
  if (saved) {
    const resolved = expandTilde(saved, home)
    await grantSpaceAccess(resolved)
    return resolved
  }
  return join(home, '.nexus', 'artifacts')
}

function spaceLabel(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
  return `◇ (${name})`
}

export function tauriSource(): FileSource {
  const baseRoots: FileRoot[] = [
    { id: 'home', label: '~ (Home)', home: () => homeDir() },
    { id: 'artifacts', label: '⬡ (Nexus Artifacts)', home: () => artifactsHome() },
  ]
  return {
    kind: 'tauri',
    roots: () => {
      const spaces = getSharedSpaces().spaces.map((space, idx) => ({
        id: `space:${idx}:${space}`,
        label: spaceLabel(space),
        home: async () => {
          const home = await homeDir()
          const resolved = expandTilde(space, home)
          await grantSpaceAccess(resolved)
          return resolved
        },
      }))
      return [...baseRoots, ...spaces]
    },
    canOpen: true,

    async readDir(path) {
      const entries = await readDir(path)
      return Promise.all(
        entries.map(async (entry) => {
          const full = await join(path, entry.name)
          let size: number | undefined
          let modified: number | undefined
          if (!entry.isDirectory) {
            try {
              const info = await stat(full)
              size = info.size
              modified = info.mtime?.getTime()
            } catch {
              // The entry can vanish between readDir and stat; list it anyway.
            }
          }
          return { name: entry.name, path: full, isDir: entry.isDirectory, size, modified }
        }),
      )
    },

    readText: (path) => readTextFile(path),
    assetUrl: (path) => convertFileSrc(path),
    openPath: (path) => openPath(path),
  }
}

// --- Fixture: real little trees bundled with the widget ---

type FixtureNode =
  | { kind: 'dir'; name: string; children: FixtureNode[] }
  | { kind: 'file'; name: string; text?: string; asset?: string; size?: number; modified?: number }

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
// A fixed clock keeps fixture dates and tests stable.
const NOW = Date.UTC(2026, 10, 21, 12)

const HOME_TREE: FixtureNode = {
  kind: 'dir',
  name: 'home',
  children: [
    {
      kind: 'dir',
      name: 'design',
      children: [
        { kind: 'file', name: 'colors.md', text: colors, size: colors.length, modified: NOW - 6 * HOUR },
      ],
    },
    { kind: 'file', name: 'readme.md', text: readme, size: readme.length, modified: NOW - 2 * HOUR },
    { kind: 'file', name: 'notes.txt', text: notes, size: notes.length, modified: NOW - DAY },
    { kind: 'file', name: 'hello.ts', text: code, size: code.length, modified: NOW - 2 * DAY },
    { kind: 'file', name: 'dot.png', asset: dotPng, size: 550, modified: NOW - 3 * DAY },
    { kind: 'file', name: 'tone.wav', asset: toneWav, size: 8_044, modified: NOW - 4 * DAY },
    { kind: 'file', name: 'clip.mp4', asset: clipMp4, size: 1_493, modified: NOW - 5 * DAY },
    { kind: 'file', name: 'spec.pdf', asset: specPdf, size: 130, modified: NOW - 6 * DAY },
    { kind: 'file', name: 'bundle.zip', asset: bundleZip, size: 22, modified: NOW - 8 * DAY },
  ],
}

// Stand-ins for what the engine writes into its artifact root: reports,
// summaries, and structured outputs from supervised tasks.
const report = [
  '# Local weather research',
  '',
  'Request: "what is the weather like today"',
  '',
  '## web_search -- task:weather-search',
  '',
  'Conditions today are partly cloudy with a high near 18°C.',
  '',
  'Evidence: web:search, https://example.com/weather',
  '',
  'Sources are receipt-verified task summaries; no external claims.',
].join('\n')

const summary = [
  'Task: summarize the retrieval run',
  'Status: completed',
  'Sources: 3 pages read, 1 report written',
].join('\n')

const ARTIFACTS_TREE: FixtureNode = {
  kind: 'dir',
  name: 'artifacts',
  children: [
    { kind: 'file', name: 'research-report.md', text: report, size: report.length, modified: NOW - 3 * HOUR },
    { kind: 'file', name: 'run-summary.txt', text: summary, size: summary.length, modified: NOW - 2 * HOUR },
  ],
}

const HOME = 'fixture://home'
const ARTIFACTS = 'fixture://artifacts'

function childAt(path: string): FixtureNode | null {
  for (const [rootPath, tree] of [[HOME, HOME_TREE], [ARTIFACTS, ARTIFACTS_TREE]] as const) {
    if (path === rootPath) return tree
    if (!path.startsWith(`${rootPath}/`)) continue
    let node: FixtureNode = tree
    for (const part of path.slice(rootPath.length + 1).split('/')) {
      if (node.kind !== 'dir') return null
      const next = node.children.find((child) => child.name === part)
      if (!next) return null
      node = next
    }
    return node
  }
  return null
}

function entryFor(node: FixtureNode, parent: string): FileEntry {
  return {
    name: node.name,
    path: `${parent}/${node.name}`,
    isDir: node.kind === 'dir',
    size: node.kind === 'file' ? node.size : undefined,
    modified: node.kind === 'file' ? node.modified : undefined,
  }
}

export const fixtureSource: FileSource = {
  kind: 'fixture',
  roots: () => [
    { id: 'home', label: '~ (Home)', home: async () => HOME },
    { id: 'artifacts', label: '⬡ (Nexus Artifacts)', home: async () => ARTIFACTS },
  ],
  canOpen: false,

  async readDir(path) {
    const node = childAt(path)
    if (!node || node.kind !== 'dir') throw new Error(`no folder at ${path}.`)
    return node.children.map((child) => entryFor(child, path))
  },

  async readText(path) {
    const node = childAt(path)
    if (!node || node.kind !== 'file') throw new Error(`no file at ${path}.`)
    if (node.text === undefined) throw new Error(`${node.name} has no text preview.`)
    return node.text
  },

  assetUrl(path) {
    const node = childAt(path)
    return node?.kind === 'file' ? (node.asset ?? '') : ''
  },

  async openPath() {
    throw new Error('opening files needs the desktop app.')
  },
}

/** Real roots inside Tauri, the bundled fixtures everywhere else. */
export function defaultFileSource(): FileSource {
  return isTauri() ? tauriSource() : fixtureSource
}
