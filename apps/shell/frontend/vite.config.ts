import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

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
    port: 5173,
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
        headers: { Authorization: `Bearer ${process.env.NEXUS_API_TOKEN ?? ''}` },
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
