import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

function readRootEnvToken(): string {
  if (process.env.NEXUS_API_TOKEN) return process.env.NEXUS_API_TOKEN
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url))
  if (!existsSync(envPath)) return ''
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    if (trimmed.slice(0, eq).trim() === 'NEXUS_API_TOKEN') {
      return trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '')
    }
  }
  return ''
}

const retrievalToken = readRootEnvToken()

const engineTarget = new URL(process.env.VITE_NEXUS_ENGINE_URL || 'http://127.0.0.1:8000')
if (engineTarget.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(engineTarget.hostname)) {
  throw new Error('The retrieval proxy requires a loopback HTTP engine URL.')
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@nexus/ipc': fileURLToPath(
        new URL('../../../modules/ipc/contract.ts', import.meta.url),
      ),
    },
  },
  server: {
    // 1420 sits outside Windows' reserved (winnat/Hyper-V) port ranges — 5173
    // fell into 5141-5240 on some machines and bind() failed with EACCES.
    // strictPort keeps the Tauri devUrl and the proxy origin checks honest.
    port: 1420,
    strictPort: true,
    proxy: {
      '^/api/v1/agent/runs(?:$|/[0-9a-f-]{36}(?:/(?:resume|cancel))?$)': {
        target: engineTarget.origin,
        bypass(req, res) {
          const host = req.headers.host
          const sameOrigin = req.method === 'GET'
            ? req.headers['sec-fetch-site'] === 'same-origin'
            : req.method === 'POST' && req.headers.origin === `http://${host}`
              && req.headers['content-type'] === 'application/json'
          if (!['127.0.0.1', 'localhost'].includes(host?.split(':')[0] ?? '') || !sameOrigin) {
            res.statusCode = 403
            res.end()
            return false
          }
        },
      },
      '^/api/v1/web/(search|browse)$': {
        target: engineTarget.origin,
        headers: { Authorization: `Bearer ${retrievalToken}` },
        bypass(req, res) {
          // Only the same-origin local preview can use the credentialed proxy.
          if (req.method !== 'POST' || req.headers.origin !== `http://${req.headers.host}`
              || !['127.0.0.1', 'localhost'].includes(req.headers.host?.split(':')[0] ?? '')
              || req.headers['content-type'] !== 'application/json') {
            res.statusCode = 403
            res.end()
            return false
          }
        },
      },
    },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    // Node 25's native storage shadows jsdom storage without a backing file.
    execArgv: Number(process.versions.node.split('.')[0]) >= 25 ? ['--no-experimental-webstorage'] : [],
    setupFiles: ['src/ui/testing/setup.ts'],
    css: true,
    clearMocks: true,
  },
})
