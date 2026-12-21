/**
 * Conformance fixture on Node, served by the kit's HTTP stack (`createMcpApp`).
 * LEGACY=stateless|sessionful selects how 2025-era clients are served.
 */
import { serve } from '@hono/node-server'
import { createMcpApp } from '../src/http/app.ts'
import { createSessionfulLegacyHandler } from '../src/http/legacy-sessions.ts'
import { createMcpServer, setNotifier } from './fixture.ts'

// ===== HTTP: the kit's own stack =====

const PORT = Number(process.env.PORT ?? 3000)
const LOCALHOST = ['localhost', '127.0.0.1', '[::1]']
const factory = () => createMcpServer()
const LEGACY = process.env.LEGACY ?? 'sessionful'
if (LEGACY !== 'stateless' && LEGACY !== 'sessionful') {
  throw new Error(`LEGACY must be stateless or sessionful, got ${LEGACY}`)
}

const { app, mcp, close } = createMcpApp({
  serverFactory: factory,
  resourceUrl: new URL(`http://localhost:${PORT}/mcp`),
  allowedHosts: LOCALHOST,
  allowedOrigins: LOCALHOST,
  auth: false,
  legacy: LEGACY === 'stateless' ? 'stateless' : createSessionfulLegacyHandler(factory),
  // Negative scenarios deliberately send invalid requests; keep the output readable.
  onError: () => undefined,
})

setNotifier(mcp.notify)

const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: PORT }, (info) => {
  console.info(
    `Conformance fixture server (legacy: ${LEGACY}) on http://localhost:${info.port}/mcp`,
  )
})

function shutdown(): void {
  void close().finally(() => server.close(() => process.exit(0)))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
