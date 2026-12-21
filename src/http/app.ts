import { hostHeaderValidation, originValidation } from '@modelcontextprotocol/hono'
import {
  type AuthInfo,
  bearerAuthChallengeResponse,
  createMcpHandler,
  isJsonContentType,
  isLegacyRequest,
  type McpHttpHandler,
  type McpServerFactory,
  OAuthError,
  OAuthErrorCode,
  type OAuthTokenVerifier,
  validateOriginHeader,
  verifyBearerToken,
} from '@modelcontextprotocol/server'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import {
  protectedResourceMetadata,
  protectedResourceMetadataPaths,
  protectedResourceMetadataUrl,
} from '../auth/protected-resource.ts'

/** A handler serving 2025-era traffic with protocol sessions (see `legacy-sessions.ts`). */
export interface SessionfulLegacyHandler {
  fetch(request: Request, options: { authInfo?: AuthInfo; parsedBody?: unknown }): Promise<Response>
  close(): Promise<void>
  /** Number of open sessions (monitoring and tests). */
  size?(): number
}

export interface McpAppAuthOptions {
  verifier: OAuthTokenVerifier
  authorizationServers: string[]
  /**
   * Minimal scopes for basic use: advertised as `scopes_supported` and in the `scope` parameter
   * of 401 challenges. Further scopes are requested through per-tool `403` step-up challenges.
   */
  scopesSupported: readonly string[]
}

export interface McpAppOptions {
  /** Builds a fresh MCP server per request. */
  serverFactory: McpServerFactory
  /** Canonical URL of the MCP endpoint; its path is where the endpoint is mounted. */
  resourceUrl: URL
  /** Hostnames accepted in `Host` (DNS rebinding protection). */
  allowedHosts: string[]
  /** Hostnames accepted in `Origin`. Requests without `Origin` (non-browser clients) pass. */
  allowedOrigins: string[]
  /**
   * Bearer-token protection (OAuth 2.1 resource server). `false` serves the endpoint without
   * authentication and is only meant for the conformance fixture and local experiments.
   */
  auth: McpAppAuthOptions | false
  /** Serving of 2025-era clients: stateless fallback (default), reject, or a sessionful handler. */
  legacy?: 'stateless' | 'reject' | SessionfulLegacyHandler
  resourceName?: string
  documentationUrl?: string
  maxRequestBodyBytes?: number
  onError?: (error: Error) => void
}

export interface McpApp {
  app: Hono
  mcp: McpHttpHandler
  close(): Promise<void>
}

const ALLOWED_REQUEST_HEADERS = [
  'Authorization',
  'Content-Type',
  'Accept',
  'MCP-Protocol-Version',
  'Mcp-Method',
  'Mcp-Name',
  'Mcp-Session-Id',
  'Last-Event-ID',
  'traceparent',
  'tracestate',
]

function jsonRpcError(
  status: number,
  code: number,
  message: string,
  headers?: HeadersInit,
): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/**
 * `server/discover` may be called without a token so clients (and registries) can learn what
 * the server supports before authorizing. Only a single, well-formed discover request that also
 * declares itself in the `Mcp-Method` header qualifies — the SDK then re-validates the header
 * against the body (`-32020` on mismatch), so the header cannot smuggle another method.
 * A request that does carry an `Authorization` header is always verified: an invalid, expired
 * or foreign token gets `401` even on discover, never silently treated as anonymous.
 */
function isAnonymousDiscover(request: Request, body: unknown): boolean {
  if (request.headers.has('authorization')) return false
  if (request.headers.get('mcp-method') !== 'server/discover') return false
  return (
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    (body as { method?: unknown }).method === 'server/discover'
  )
}

/**
 * The MCP HTTP application, identical on Cloudflare Workers and Node:
 *
 * - `POST <mcp path>`: Streamable HTTP (2026-07-28 per-request, plus 2025-era clients).
 * - `GET|DELETE <mcp path>`: `405` unless a sessionful legacy handler owns the session.
 * - `GET /.well-known/oauth-protected-resource[/<mcp path>]`: RFC 9728 metadata.
 * - `GET /healthz`: liveness.
 */
export function createMcpApp(options: McpAppOptions): McpApp {
  const mcpPath = options.resourceUrl.pathname
  const legacy = options.legacy ?? 'stateless'
  const sessionful = typeof legacy === 'object' ? legacy : undefined
  // Rejected requests (bad headers, unsupported versions...) are reported here too, so log the
  // message only; pass `onError` to forward errors to your monitoring.
  const onError = options.onError ?? ((error: Error) => console.warn(`[mcp] ${error.message}`))

  const mcp = createMcpHandler(options.serverFactory, {
    legacy: legacy === 'reject' || sessionful ? 'reject' : 'stateless',
    onerror: onError,
  })

  const auth = options.auth
  const metadataUrl = protectedResourceMetadataUrl(options.resourceUrl)
  const app = new Hono()

  app.onError((error, c) => {
    onError(error)
    // The MCP endpoint speaks JSON-RPC, so its failures do too.
    if (c.req.path === mcpPath) return jsonRpcError(500, -32603, 'Internal error')
    return c.json({ error: 'internal_error' }, 500)
  })

  app.get('/healthz', (c) => c.json({ status: 'ok' }))

  if (auth) {
    const metadata = protectedResourceMetadata({
      resourceUrl: options.resourceUrl,
      authorizationServers: auth.authorizationServers,
      scopesSupported: auth.scopesSupported,
      ...(options.resourceName ? { resourceName: options.resourceName } : {}),
      ...(options.documentationUrl ? { documentationUrl: options.documentationUrl } : {}),
    })
    for (const path of protectedResourceMetadataPaths(options.resourceUrl)) {
      app.use(path, cors({ origin: '*', allowMethods: ['GET', 'OPTIONS'] }))
      app.get(path, (c) => {
        c.header('cache-control', 'public, max-age=3600')
        return c.json(metadata)
      })
    }
  }

  // DNS rebinding protection and browser-origin checks run before anything else on the endpoint.
  app.use(mcpPath, hostHeaderValidation(options.allowedHosts))
  app.use(mcpPath, originValidation(options.allowedOrigins))
  app.use(
    mcpPath,
    cors({
      // Reflect only allowed origins. originValidation above already answers 403 for the rest;
      // checking again here keeps CORS safe even if the middleware order changes.
      origin: (origin) => (validateOriginHeader(origin, options.allowedOrigins).ok ? origin : null),
      allowMethods: ['POST', 'GET', 'DELETE', 'OPTIONS'],
      allowHeaders: ALLOWED_REQUEST_HEADERS,
      exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'MCP-Protocol-Version'],
      maxAge: 600,
    }),
  )

  const authenticate = async (request: Request): Promise<AuthInfo | Response | undefined> => {
    if (!auth) return undefined
    if (!request.headers.has('authorization')) {
      // No credentials at all: per RFC 6750 §3.1 the challenge carries no error code, only where
      // to find the authorization server and which scopes to ask for.
      const params = [`resource_metadata="${metadataUrl}"`]
      if (auth.scopesSupported.length > 0) params.push(`scope="${auth.scopesSupported.join(' ')}"`)
      return new Response(
        JSON.stringify({ error: 'unauthorized', error_description: 'Authorization required' }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json',
            'www-authenticate': `Bearer ${params.join(', ')}`,
          },
        },
      )
    }
    try {
      return await verifyBearerToken(request.headers.get('authorization'), {
        verifier: auth.verifier,
        expectedResource: options.resourceUrl,
        resourceMetadataUrl: metadataUrl,
      })
    } catch (error) {
      if (error instanceof OAuthError && error.code === OAuthErrorCode.TemporarilyUnavailable) {
        // The authorization server's keys could not be loaded: a retryable server-side outage.
        // No WWW-Authenticate challenge, so clients keep their token and retry later.
        onError(error)
        return new Response(
          JSON.stringify({ error: error.code, error_description: error.message }),
          { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '30' } },
        )
      }
      return bearerAuthChallengeResponse(error, {
        requiredScopes: [...auth.scopesSupported],
        resourceMetadataUrl: metadataUrl,
      })
    }
  }

  const sessionOperation = async (c: Context): Promise<Response> => {
    if (sessionful && c.req.header('mcp-session-id')) {
      const authInfo = await authenticate(c.req.raw)
      if (authInfo instanceof Response) return authInfo
      return sessionful.fetch(c.req.raw, authInfo ? { authInfo } : {})
    }
    // 2026-07-28 has no GET stream and no sessions to delete.
    return c.body(null, 405, { allow: 'POST' })
  }
  app.get(mcpPath, sessionOperation)
  app.delete(mcpPath, sessionOperation)

  app.post(
    mcpPath,
    bodyLimit({
      maxSize: options.maxRequestBodyBytes ?? 1024 * 1024,
      onError: () => jsonRpcError(413, -32600, 'Request body too large'),
    }),
    async (c) => {
      const request = c.req.raw
      if (!isJsonContentType(request.headers.get('content-type'))) {
        return jsonRpcError(415, -32600, 'Content-Type must be application/json')
      }
      let body: unknown
      try {
        body = JSON.parse(await request.clone().text())
      } catch {
        return jsonRpcError(400, -32700, 'Parse error: invalid JSON')
      }

      let authInfo: AuthInfo | undefined
      if (!isAnonymousDiscover(request, body)) {
        const result = await authenticate(request)
        if (result instanceof Response) return result
        authInfo = result
      }
      const requestOptions = { parsedBody: body, ...(authInfo ? { authInfo } : {}) }

      if (sessionful && (await isLegacyRequest(request, body))) {
        return sessionful.fetch(request, requestOptions)
      }
      return mcp.fetch(request, requestOptions)
    },
  )

  return {
    app,
    mcp,
    async close() {
      await mcp.close()
      await sessionful?.close()
    },
  }
}
