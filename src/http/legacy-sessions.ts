import {
  type AuthInfo,
  isInitializeRequest,
  type McpServer,
  type McpServerFactory,
  type Server,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server'
import { subjectOf } from '../auth/jwt-verifier.ts'
import type { SessionfulLegacyHandler } from './app.ts'

interface Session {
  transport: WebStandardStreamableHTTPServerTransport
  server: McpServer | Server
  /** The principal that opened the session; every later request must present the same one. */
  owner: string | undefined
  lastSeen: number
}

export interface SessionfulLegacyOptions {
  maxSessions?: number
  idleTimeoutMs?: number
  onError?: (error: Error) => void
  now?: () => number
}

function notFound(): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32001, message: 'Session not found' },
    }),
    { status: 404, headers: { 'content-type': 'application/json' } },
  )
}

function ownerOf(authInfo: AuthInfo | undefined): string | undefined {
  return subjectOf(authInfo) ?? authInfo?.clientId
}

/**
 * Serves 2025-06-18 / 2025-11-25 clients with real protocol sessions (initialize handshake,
 * `Mcp-Session-Id`, GET notification stream, DELETE), which older clients need for
 * server-to-client requests such as sampling, elicitation and resource subscriptions.
 *
 * Sessions live in this process's memory, so use it only on a single Node instance (or behind
 * sticky sessions). Cloudflare Workers and multi-instance deployments should keep the default
 * stateless fallback. Sessions are bound to the authenticated principal: a session id presented
 * with another user's token is answered `404`, so the id alone is never a credential.
 */
export function createSessionfulLegacyHandler(
  factory: McpServerFactory,
  options: SessionfulLegacyOptions = {},
): SessionfulLegacyHandler {
  const sessions = new Map<string, Session>()
  const maxSessions = options.maxSessions ?? 1000
  const idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60 * 1000
  const now = options.now ?? Date.now
  let lastSweep = now()

  const closeSession = async (id: string): Promise<void> => {
    const session = sessions.get(id)
    if (!session) return
    sessions.delete(id)
    await session.server.close().catch((error: unknown) => options.onError?.(error as Error))
  }

  const expireIdle = async (): Promise<void> => {
    const cutoff = now() - idleTimeoutMs
    for (const [id, session] of sessions) {
      if (session.lastSeen < cutoff) await closeSession(id)
    }
  }

  /** Before opening a session: expire idle ones, then make room if still full. */
  const sweep = async (): Promise<void> => {
    await expireIdle()
    // Still full: drop the least recently used sessions.
    const overflow = sessions.size - maxSessions + 1
    if (overflow > 0) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)
      for (const [id] of oldest.slice(0, overflow)) await closeSession(id)
    }
  }

  return {
    async fetch(request, { authInfo, parsedBody }) {
      // Expire idle sessions on any request (at most once per minute), not only when a new
      // session is created, so an idle server does not keep stale sessions forever.
      if (now() - lastSweep >= Math.min(60_000, idleTimeoutMs)) {
        lastSweep = now()
        await expireIdle()
      }
      const handleOptions = { ...(authInfo ? { authInfo } : {}), parsedBody }
      const sessionId = request.headers.get('mcp-session-id')
      if (sessionId) {
        const session = sessions.get(sessionId)
        if (!session || session.owner !== ownerOf(authInfo)) return notFound()
        session.lastSeen = now()
        return session.transport.handleRequest(request, handleOptions)
      }

      if (request.method !== 'POST' || !isInitializeRequest(parsedBody)) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32000, message: 'Bad Request: Mcp-Session-Id header is required' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        )
      }

      await sweep()
      const server = await factory({
        era: 'legacy',
        ...(authInfo ? { authInfo } : {}),
        requestInfo: request,
      })
      const owner = ownerOf(authInfo)
      const transport: WebStandardStreamableHTTPServerTransport =
        new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (id) => {
            sessions.set(id, { transport, server, owner, lastSeen: now() })
          },
          onsessionclosed: (id) => {
            void closeSession(id)
          },
        })
      await server.connect(transport)
      return transport.handleRequest(request, handleOptions)
    },

    async close() {
      await Promise.all([...sessions.keys()].map(closeSession))
    },

    size() {
      return sessions.size
    },
  }
}
