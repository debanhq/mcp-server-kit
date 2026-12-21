import { McpServer, type McpServerFactory } from '@modelcontextprotocol/server'
import type { NotesStore } from '../storage/notes-store.ts'
import { registerNotesTools } from './tools/notes.ts'
import { registerUnitTools } from './tools/units.ts'
import { registerWeatherTools, type WeatherDeps } from './tools/weather.ts'

export const SERVER_INFO = {
  name: 'mcp-server-kit',
  title: 'MCP Server Kit example server',
  version: '0.1.0',
} as const

export interface ServerDeps extends WeatherDeps {
  notes: NotesStore
}

/**
 * Builds the per-request MCP server factory.
 *
 * `createMcpHandler` calls the factory once per HTTP request (2026-07-28 is stateless), so the
 * factory must be cheap and must not hold per-user state itself: keep state in `deps` (a store,
 * a database client) and key it by the verified user id.
 *
 * Tools are registered in a fixed order, so `tools/list` is deterministic.
 */
export function createServerFactory(deps: ServerDeps): McpServerFactory {
  return () => {
    const server = new McpServer(SERVER_INFO, {
      capabilities: { tools: {}, resources: {} },
      instructions:
        'Example tools: unit conversion, current weather and a personal notebook scoped to the signed-in user.',
      cacheHints: {
        // Tool and template lists only change on deploy, and are the same for every user.
        'tools/list': { ttlMs: 300_000, cacheScope: 'public' },
        'resources/templates/list': { ttlMs: 300_000, cacheScope: 'public' },
        'resources/list': { ttlMs: 0, cacheScope: 'private' },
        'server/discover': { ttlMs: 300_000, cacheScope: 'public' },
      },
    })
    registerUnitTools(server)
    registerWeatherTools(server, deps)
    registerNotesTools(server, deps)
    return server
  }
}
