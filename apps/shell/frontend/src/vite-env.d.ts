/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly DEV: boolean
  readonly PROD: boolean
  readonly MODE: string
  /** `fixture` shows the bundled agents roster instead of the engine (offline development). */
  readonly VITE_NEXUS_ROSTER?: string
  /** `1` routes agent runs through the engine instead of the local keyword parser. */
  readonly VITE_NEXUS_ENGINE?: string
  readonly VITE_NEXUS_ENGINE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
