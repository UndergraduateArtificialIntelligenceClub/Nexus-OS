import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@nexus/window-state': fileURLToPath(
        new URL('../../../modules/window-state/types.ts', import.meta.url),
      ),
      '@nexus/ipc': fileURLToPath(
        new URL('../../../modules/ipc/contract.ts', import.meta.url),
      ),
    },
  },
  server: {
    port: 5173,
    proxy: process.env.VITE_BROWSER_RETRIEVAL === '1' ? {
      '^/api/v1/agent/runs(?:$|/[0-9a-f-]{36}(?:/(?:resume|cancel))?$)': {
        target: 'http://127.0.0.1:8019',
        bypass(req, res) {
          const host = req.headers.host
          const sameOrigin = req.method === 'GET'
            ? req.headers['sec-fetch-site'] === 'same-origin'
            : req.method === 'POST' && req.headers.origin === `http://${host}`
              && req.headers['content-type'] === 'application/json'
          if (host?.split(':')[0] !== '127.0.0.1' || !sameOrigin) {
            res.statusCode = 403
            res.end()
            return false
          }
        },
      },
      '^/api/v1/web/(search|browse)$': {
        target: 'http://127.0.0.1:8019',
        headers: { Authorization: `Bearer ${process.env.NEXUS_API_TOKEN ?? ''}` },
        bypass(req, res) {
          // Only the same-origin local preview can use the credentialed proxy.
          if (req.method !== 'POST' || req.headers.origin !== `http://${req.headers.host}`
              || req.headers.host?.split(':')[0] !== '127.0.0.1'
              || req.headers['content-type'] !== 'application/json') {
            res.statusCode = 403
            res.end()
            return false
          }
        },
      },
    } : undefined,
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
