/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly DEV: boolean
  readonly PROD: boolean
  readonly MODE: string
  /** `fixture` shows the bundled agents roster instead of the engine (offline development). */
  readonly VITE_NEXUS_ROSTER?: string
  /** Where the AI-Core engine listens; wins over the URL saved in Settings. */
  readonly VITE_NEXUS_ENGINE_URL?: string
  /** `0` serves the browser widget from bundled fixtures instead of the engine. */
  readonly VITE_BROWSER_RETRIEVAL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
