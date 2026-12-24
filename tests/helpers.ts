import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose'
import { type AppConfig, loadConfig } from '../src/config.ts'
import type { McpApp } from '../src/http/app.ts'
import { buildApp } from '../src/http/build.ts'
import { MemoryNotesStore } from '../src/storage/notes-store.ts'

export const RESOURCE = 'https://mcp.example.test/mcp'
export const ISSUER = 'https://auth.example.test/'
export const ALL_SCOPES = 'weather:read notes:read notes:write'
export const MODERN = '2026-07-28'

export interface TestKeys {
  privateKey: CryptoKey
  jwks: { keys: JWK[] }
}

export async function createKeys(): Promise<TestKeys> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true })
  const jwk = await exportJWK(publicKey)
  jwk.kid = 'test-key'
  jwk.alg = 'ES256'
  return { privateKey, jwks: { keys: [jwk] } }
}

export interface TokenOptions {
  sub?: string | undefined
  scope?: string
  audience?: string | string[]
  issuer?: string
  expiresIn?: string | number
  key?: CryptoKey
  claims?: Record<string, unknown>
}

export async function mintToken(keys: TestKeys, options: TokenOptions = {}): Promise<string> {
  const jwt = new SignJWT({
    scope: options.scope ?? ALL_SCOPES,
    client_id: 'test-client',
    ...options.claims,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key', typ: 'at+jwt' })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? RESOURCE)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '5m')
  if (options.sub !== undefined) jwt.setSubject(options.sub)
  else if (!('sub' in options)) jwt.setSubject('alice')
  return jwt.sign(options.key ?? keys.privateKey)
}

export function testConfig(keys: TestKeys, overrides: Record<string, string> = {}): AppConfig {
  const env = {
    MCP_SERVER_URL: RESOURCE,
    AUTH_ISSUER: ISSUER,
    AUTH_JWKS: JSON.stringify(keys.jwks),
    ALLOWED_ORIGINS: 'app.example.test',
    ...overrides,
  }
  // Tests serve a public-looking URL with a throwaway key, which a real server refuses.
  return loadConfig(env, { skipProductionChecks: true })
}

export interface TestApp extends McpApp {
  upstreamCalls: Request[]
}

/** The real app with a fake upstream weather API, so tests never hit the network. */
export function createTestApp(
  keys: TestKeys,
  overrides: Record<string, string> = {},
  options: { allowSessionful?: boolean } = {},
): TestApp {
  const upstreamCalls: Request[] = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    upstreamCalls.push(request)
    const url = new URL(request.url)
    if (url.pathname === '/v1/search') {
      return Response.json({
        results: [{ name: 'Berlin', country: 'Germany', latitude: 52.52, longitude: 13.41 }],
      })
    }
    return Response.json({
      current: {
        time: '2026-12-22T10:00',
        temperature_2m: 3.5,
        relative_humidity_2m: 81,
        wind_speed_10m: 12.4,
        weather_code: 3,
      },
    })
  }
  const app = buildApp({
    config: testConfig(keys, overrides),
    notes: new MemoryNotesStore(),
    fetch: fakeFetch,
    allowSessionful: options.allowSessionful ?? false,
  })
  return { ...app, upstreamCalls }
}

/** Per-request `_meta` envelope of a 2026-07-28 request. */
export function envelope(version = MODERN): Record<string, unknown> {
  return {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
  }
}

export interface RpcOptions {
  token?: string
  headers?: Record<string, string>
  version?: string
  name?: string
  id?: number
}

/** A raw 2026-07-28 JSON-RPC POST with the required headers. */
export function rpcRequest(
  method: string,
  params: Record<string, unknown> = {},
  options: RpcOptions = {},
): Request {
  const version = options.version ?? MODERN
  const headers: Record<string, string> = {
    host: new URL(RESOURCE).host,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': version,
    'mcp-method': method,
  }
  if (options.name) headers['mcp-name'] = options.name
  if (options.token) headers.authorization = `Bearer ${options.token}`
  return new Request(RESOURCE, {
    method: 'POST',
    headers: { ...headers, ...options.headers },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: options.id ?? 1,
      method,
      params: { ...params, _meta: envelope(version) },
    }),
  })
}

/** Parse a JSON or single-message SSE response body into the JSON-RPC message. */
export async function readMessage(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.startsWith('{'))
    const last = data.at(-1)
    if (!last) throw new Error(`No SSE data in: ${text}`)
    return JSON.parse(last) as Record<string, unknown>
  }
  return JSON.parse(text) as Record<string, unknown>
}

export function resultOf(message: Record<string, unknown>): Record<string, unknown> {
  if (message.error) throw new Error(`JSON-RPC error: ${JSON.stringify(message.error)}`)
  return message.result as Record<string, unknown>
}
