import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import type { Connect, Plugin } from 'vite'

/**
 * Serves ../api/relay.ts locally the way Vercel does in production. The keys are
 * read here, on the server side, and never become part of the app.
 */
function localApi(): Plugin {
  const env = loadEnv('', '..', ['CHANNELS_', 'CIRCLE_AGENT_', 'CRON_'])
  for (const name of ['CHANNELS_API_KEY', 'CIRCLE_AGENT_SECRET', 'CRON_SECRET']) process.env[name] ??= env[name]
  type Handler = (request: Request) => Promise<Response>
  const handle: Connect.NextHandleFunction = async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const api = (await import('../api/relay.ts')) as { POST: Handler; GET: Handler }
    const get = req.method === 'GET'
    const answer = await (get ? api.GET : api.POST)(
      new Request(`http://${req.headers.host}/api/relay`, {
        method: get ? 'GET' : 'POST',
        headers: { origin: req.headers.origin ?? '', host: req.headers.host ?? '', authorization: req.headers.authorization ?? '' },
        body: get ? undefined : Buffer.concat(chunks),
      }),
    )
    res.writeHead(answer.status, { 'content-type': 'application/json' })
    res.end(await answer.text())
  }
  return {
    name: 'turn-local-api',
    configureServer: (server) => void server.middlewares.use('/api/relay', handle),
    configurePreviewServer: (server) => void server.middlewares.use('/api/relay', handle),
  }
}

export default defineConfig({
  plugins: [react(), localApi()],
  // The kit is published under two names, and one of its wallets imports the
  // other one. Both must be the same copy.
  resolve: { alias: { '@creit.tech/stellar-wallets-kit': '@creit-tech/stellar-wallets-kit' } },
  // deployments/testnet.json lives one level up and is shared with the scripts.
  server: { fs: { allow: ['..'] } },
  // Two pages: the home page at / and the app at /app/.
  build: {
    target: 'es2023',
    rollupOptions: {
      input: { site: resolve(import.meta.dirname, 'index.html'), app: resolve(import.meta.dirname, 'app/index.html') },
    },
  },
})
