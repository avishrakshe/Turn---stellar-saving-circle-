import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import type { Connect, Plugin } from 'vite'

/**
 * Serves ../api/relay.ts locally the way Vercel does in production. The key is
 * read here, on the server side, and never becomes part of the app.
 */
function localApi(): Plugin {
  process.env.CHANNELS_API_KEY ??= loadEnv('', '..', 'CHANNELS_').CHANNELS_API_KEY
  const handle: Connect.NextHandleFunction = async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const { POST } = (await import('../api/relay.ts')) as { POST: (request: Request) => Promise<Response> }
    const answer = await POST(
      new Request(`http://${req.headers.host}/api/relay`, {
        method: 'POST',
        headers: { origin: req.headers.origin ?? '', host: req.headers.host ?? '' },
        body: Buffer.concat(chunks),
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
  build: { target: 'es2023' },
})
