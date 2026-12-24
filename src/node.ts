import { serve } from '@hono/node-server'
import { configWarnings, loadConfig } from './config.ts'
import { buildApp } from './http/build.ts'
import { MemoryNotesStore } from './storage/notes-store.ts'

const config = loadConfig(process.env, { runtime: 'node' })
for (const warning of configWarnings(config)) console.warn(`Warning: ${warning}`)
const { app, close } = buildApp({
  config,
  notes: new MemoryNotesStore(),
  allowSessionful: true,
})

// Bind to loopback by default; set HOST=0.0.0.0 in containers (behind a TLS-terminating proxy).
const hostname = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 8787)

const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.info(
    `MCP server listening on http://${hostname}:${info.port}${config.resourceUrl.pathname}`,
  )
  console.info(`Canonical resource URI: ${config.resourceUrl.href}`)
})

function shutdown(): void {
  void close().finally(() => server.close(() => process.exit(0)))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
