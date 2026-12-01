import { isTauri } from '@tauri-apps/api/core'
import { BaseDirectory, exists, mkdir, readDir, readTextFile, remove, writeTextFile } from '@tauri-apps/plugin-fs'

// Persistent string storage for shell apps. Notes is the first client; anything
// that has to survive a relaunch can use the same seam. In Tauri each key is a
// plain text file under AppData (`notes/scratchpad` → `storage/notes/…txt`);
// in a browser (`npm run dev`) the same contract falls back to localStorage,
// so widgets stay usable outside the desktop shell.

export interface KeyValueStorage {
  readonly kind: 'tauri' | 'local' | 'memory'
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
  /** Every stored key (sorted) that starts with `prefix`, or all keys when omitted. */
  list(prefix?: string): Promise<string[]>
}

/** Keys become file paths, so keep them boring and portable. Slashes nest. */
const KEY_RE = /^[a-z0-9][a-z0-9/._-]*$/

function checkKey(key: string) {
  if (!KEY_RE.test(key)) throw new Error(`invalid storage key: ${key}`)
  // No empty segments (`a//b`, trailing `/`) and no `.` / `..` steps that could
  // walk out of the storage folder on the file-backed backend.
  const boring = key.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  if (!boring) throw new Error(`invalid storage key: ${key}`)
  return key
}

// --- Tauri: one file per key under AppData/storage ---

const DIR = 'storage'
const EXT = '.txt'
const fileFor = (key: string) => `${DIR}/${checkKey(key)}${EXT}`

/** The fs calls the Tauri backend needs. Injectable so the backend is testable. */
export interface StorageFiles {
  read(path: string): Promise<string>
  write(path: string, data: string): Promise<void>
  exists(path: string): Promise<boolean>
  mkdir(path: string): Promise<void>
  remove(path: string): Promise<void>
  /** Every regular file under `dir`, as AppData-relative paths (`storage/…`), descending into subfolders. */
  list(path: string): Promise<string[]>
}

const appDataFiles: StorageFiles = {
  read: (path) => readTextFile(path, { baseDir: BaseDirectory.AppData }),
  write: (path, data) => writeTextFile(path, data, { baseDir: BaseDirectory.AppData }),
  exists: (path) => exists(path, { baseDir: BaseDirectory.AppData }),
  mkdir: (path) => mkdir(path, { baseDir: BaseDirectory.AppData, recursive: true }),
  remove: (path) => remove(path, { baseDir: BaseDirectory.AppData }),
  list: (dir) => walkFiles(dir),
}

/** Names are joined by hand so paths stay forward-slash shaped on every OS. */
async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readDir(dir, { baseDir: BaseDirectory.AppData })
  const files: string[] = []
  for (const entry of entries) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory) files.push(...(await walkFiles(path)))
    else files.push(path)
  }
  return files
}

export function tauriStorage(files: StorageFiles = appDataFiles): KeyValueStorage {
  return {
    kind: 'tauri',

    async read(key) {
      const path = fileFor(key)
      // A missing file is first launch, not a failure.
      if (!(await files.exists(path))) return null
      return files.read(path)
    },

    async write(key, value) {
      const path = fileFor(key)
      // `storage` for a plain key, the nested folder for `notes/scratchpad`.
      await files.mkdir(path.slice(0, path.lastIndexOf('/')))
      await files.write(path, value)
    },

    async remove(key) {
      const path = fileFor(key)
      if (await files.exists(path)) await files.remove(path)
    },

    async list(prefix) {
      let paths: string[]
      try {
        paths = await files.list(DIR)
      } catch {
        return [] // no storage folder yet: nothing stored, not an error
      }
      const keys = paths
        .filter((path) => path.startsWith(`${DIR}/`) && path.endsWith(EXT))
        .map((path) => path.slice(DIR.length + 1, -EXT.length))
      return keys
        .filter((key) => prefix === undefined || key.startsWith(prefix))
        .sort()
    },
  }
}

// --- Browser fallback ---

const PREFIX = 'nexus.storage.'

export function localStorageBackend(): KeyValueStorage {
  return {
    kind: 'local',
    async read(key) {
      return window.localStorage.getItem(PREFIX + checkKey(key))
    },
    async write(key, value) {
      window.localStorage.setItem(PREFIX + checkKey(key), value)
    },
    async remove(key) {
      window.localStorage.removeItem(PREFIX + checkKey(key))
    },
    async list(prefix) {
      const keys: string[] = []
      for (let i = 0; i < window.localStorage.length; i++) {
        const full = window.localStorage.key(i)
        if (full?.startsWith(PREFIX)) keys.push(full.slice(PREFIX.length))
      }
      return keys
        .filter((key) => prefix === undefined || key.startsWith(prefix))
        .sort()
    },
  }
}

// --- Test / embedding backend ---

export interface MemoryStorage extends KeyValueStorage {
  /** A copy of everything written so far, for assertions. */
  snapshot(): Record<string, string>
}

export function memoryStorage(seed: Record<string, string> = {}): MemoryStorage {
  const values = new Map(Object.entries(seed).map(([key, value]) => [checkKey(key), value]))
  return {
    kind: 'memory',
    async read(key) {
      return values.get(checkKey(key)) ?? null
    },
    async write(key, value) {
      values.set(checkKey(key), value)
    },
    async remove(key) {
      values.delete(checkKey(key))
    },
    async list(prefix) {
      return [...values.keys()]
        .filter((key) => prefix === undefined || key.startsWith(prefix))
        .sort()
    },
    snapshot() {
      return Object.fromEntries(values)
    },
  }
}

/** AppData files inside the desktop app, localStorage everywhere else. */
export function defaultStorage(): KeyValueStorage {
  return isTauri() ? tauriStorage() : localStorageBackend()
}

/**
 * Estimated bytes this shell's keys occupy (keys + UTF-8 values), for honest
 * readouts like the Settings storage row. Reads every value once — fine at
 * shell-app scale, and the only truthful way to size a set of keys.
 */
export async function estimateUsage(storage: KeyValueStorage): Promise<number> {
  const encoder = new TextEncoder()
  let bytes = 0
  for (const key of await storage.list()) {
    const value = await storage.read(key)
    if (value !== null) bytes += encoder.encode(key).length + encoder.encode(value).length
  }
  return bytes
}
