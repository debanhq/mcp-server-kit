/**
 * OAuth 2.1 resource-server requirements (J0 checklist A1–A5), exercised against the real app.
 */
import { generateKeyPair } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  createKeys,
  createTestApp,
  ISSUER,
  mintToken,
  RESOURCE,
  readMessage,
  resultOf,
  rpcRequest,
  type TestApp,
  type TestKeys,
} from '../helpers.ts'

let keys: TestKeys
let app: TestApp

beforeAll(async () => {
  keys = await createKeys()
  app = createTestApp(keys)
})

const PRM_URL = 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp'

function challengeOf(response: Response): string {
  return response.headers.get('www-authenticate') ?? ''
}

describe('A1: protected resource metadata (RFC 9728)', () => {
  it.each(['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'])(
    'serves %s',
    async (path) => {
      const response = await app.app.fetch(new Request(new URL(path, RESOURCE)))
      expect(response.status).toBe(200)
      expect(response.headers.get('access-control-allow-origin')).toBe('*')
      const metadata = (await response.json()) as Record<string, unknown>
      expect(metadata).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        // Minimal set for basic use; notes:write is obtained by step-up (A5).
        scopes_supported: ['weather:read', 'notes:read'],
        bearer_methods_supported: ['header'],
      })
    },
  )
})

describe('A1: optional metadata fields', () => {
  it('advertises resource_documentation from RESOURCE_DOCUMENTATION_URL', async () => {
    const documented = createTestApp(keys, {
      RESOURCE_DOCUMENTATION_URL: 'https://docs.example.test/mcp',
    })
    const response = await documented.app.fetch(
      new Request('https://mcp.example.test/.well-known/oauth-protected-resource/mcp'),
    )
    expect(await response.json()).toMatchObject({
      resource_documentation: 'https://docs.example.test/mcp',
      resource_name: 'MCP Server Kit example server',
    })
  })

  it('omits resource_documentation by default', async () => {
    const response = await app.app.fetch(
      new Request('https://mcp.example.test/.well-known/oauth-protected-resource/mcp'),
    )
    expect(await response.json()).not.toHaveProperty('resource_documentation')
  })
})

describe('A2: 401 challenge', () => {
  it('points to the metadata and lists scopes when the token is missing', async () => {
    const response = await app.app.fetch(rpcRequest('tools/list'))
    expect(response.status).toBe(401)
    const challenge = challengeOf(response)
    expect(challenge).toMatch(/^Bearer /)
    expect(challenge).toBe(`Bearer resource_metadata="${PRM_URL}", scope="weather:read notes:read"`)
  })

  it('omits the error code when no credentials were sent (RFC 6750 §3.1)', async () => {
    const response = await app.app.fetch(rpcRequest('tools/list'))
    expect(challengeOf(response)).not.toContain('error=')
  })

  it('includes error="invalid_token" when a token was sent and is invalid', async () => {
    const response = await app.app.fetch(rpcRequest('tools/list', {}, { token: 'not-a-jwt' }))
    expect(response.status).toBe(401)
    const challenge = challengeOf(response)
    expect(challenge).toContain('error="invalid_token"')
    expect(challenge).toContain('scope="weather:read notes:read"')
  })

  it('also protects 2025-era initialize', async () => {
    const response = await app.app.fetch(
      new Request(RESOURCE, {
        method: 'POST',
        headers: {
          host: 'mcp.example.test',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'c', version: '1' },
          },
        }),
      }),
    )
    expect(response.status).toBe(401)
  })

  it('does not accept tokens in the query string', async () => {
    const token = await mintToken(keys)
    const request = rpcRequest('tools/list')
    const response = await app.app.fetch(new Request(`${RESOURCE}?access_token=${token}`, request))
    expect(response.status).toBe(401)
  })
})

describe('anonymous server/discover', () => {
  it('works without an Authorization header', async () => {
    const response = await app.app.fetch(rpcRequest('server/discover'))
    expect(response.status).toBe(200)
  })

  it.each<[string, () => Promise<string>]>([
    ['expired', () => mintToken(keys, { expiresIn: Math.floor(Date.now() / 1000) - 120 })],
    ['forged', async () => mintToken(keys, { key: (await generateKeyPair('ES256')).privateKey })],
    [
      'issued for another resource',
      () => mintToken(keys, { audience: 'https://other.example/mcp' }),
    ],
  ])('rejects a token that is %s with 401 instead of ignoring it', async (_name, makeToken) => {
    const response = await app.app.fetch(
      rpcRequest('server/discover', {}, { token: await makeToken() }),
    )
    expect(response.status).toBe(401)
    expect(challengeOf(response)).toContain('error="invalid_token"')
  })

  it('rejects a malformed Authorization header with 401', async () => {
    const response = await app.app.fetch(
      rpcRequest('server/discover', {}, { headers: { authorization: 'Basic abc' } }),
    )
    expect(response.status).toBe(401)
  })

  it('accepts a valid token', async () => {
    const response = await app.app.fetch(
      rpcRequest('server/discover', {}, { token: await mintToken(keys) }),
    )
    expect(response.status).toBe(200)
  })
})

describe('A3: token validation', () => {
  it.each<[string, () => Promise<string>]>([
    ['wrong audience', () => mintToken(keys, { audience: 'https://other.example/mcp' })],
    ['audience without the path', () => mintToken(keys, { audience: 'https://mcp.example.test' })],
    ['wrong issuer', () => mintToken(keys, { issuer: 'https://evil.example/' })],
    ['expired', () => mintToken(keys, { expiresIn: Math.floor(Date.now() / 1000) - 120 })],
    [
      'unknown key',
      async () => mintToken(keys, { key: (await generateKeyPair('ES256')).privateKey }),
    ],
    ['garbage', async () => 'not-a-jwt'],
  ])('rejects %s with 401 invalid_token', async (_name, makeToken) => {
    const response = await app.app.fetch(rpcRequest('tools/list', {}, { token: await makeToken() }))
    expect(response.status).toBe(401)
    expect(challengeOf(response)).toContain('error="invalid_token"')
    expect(challengeOf(response)).toContain(`resource_metadata="${PRM_URL}"`)
  })

  it('accepts a valid token', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/list', {}, { token: await mintToken(keys) }),
    )
    expect(response.status).toBe(200)
  })
})

describe('A4: no token passthrough', () => {
  it('calls the upstream weather API without the client token', async () => {
    const token = await mintToken(keys)
    const response = await app.app.fetch(
      rpcRequest(
        'tools/call',
        { name: 'get_weather', arguments: { location: 'Berlin' } },
        { token, name: 'get_weather' },
      ),
    )
    const result = resultOf(await readMessage(response))
    expect(result.structuredContent).toMatchObject({
      location: 'Berlin, Germany',
      temperatureC: 3.5,
    })
    expect(app.upstreamCalls.length).toBeGreaterThan(0)
    for (const call of app.upstreamCalls) {
      expect(call.headers.get('authorization')).toBeNull()
      expect(call.url).not.toContain(token)
    }
  })
})

describe('A5: per-tool scopes', () => {
  it('answers 403 insufficient_scope with all scopes the tool needs', async () => {
    const token = await mintToken(keys, { scope: 'notes:read' })
    const response = await app.app.fetch(
      rpcRequest(
        'tools/call',
        { name: 'save_note', arguments: { title: 'x', body: 'y' } },
        { token, name: 'save_note' },
      ),
    )
    expect(response.status).toBe(403)
    const challenge = challengeOf(response)
    expect(challenge).toContain('error="insufficient_scope"')
    expect(challenge).toContain('scope="notes:write"')
    expect(challenge).toContain(`resource_metadata="${PRM_URL}"`)
  })

  it('honours the scope hierarchy (notes:write implies notes:read)', async () => {
    const token = await mintToken(keys, { scope: 'notes:write' })
    const response = await app.app.fetch(
      rpcRequest(
        'tools/call',
        { name: 'list_notes', arguments: {} },
        { token, name: 'list_notes' },
      ),
    )
    expect(response.status).toBe(200)
  })

  it('reads scopes from permissions even when scope is also present (Auth0 RBAC)', async () => {
    const token = await mintToken(keys, {
      scope: 'openid profile',
      claims: { permissions: ['notes:write'] },
    })
    const response = await app.app.fetch(
      rpcRequest(
        'tools/call',
        { name: 'save_note', arguments: { title: 'rbac', body: 'x' } },
        { token, name: 'save_note' },
      ),
    )
    expect(response.status).toBe(200)
  })

  it('tools without a scope only need a valid token', async () => {
    const token = await mintToken(keys, { scope: '' })
    const response = await app.app.fetch(
      rpcRequest(
        'tools/call',
        { name: 'convert_units', arguments: { value: 10, from: 'c', to: 'f' } },
        { token, name: 'convert_units' },
      ),
    )
    expect(resultOf(await readMessage(response)).structuredContent).toMatchObject({ value: 50 })
  })

  it('weather requires weather:read', async () => {
    const token = await mintToken(keys, { scope: 'notes:read' })
    const response = await app.app.fetch(
      rpcRequest(
        'tools/call',
        { name: 'get_weather', arguments: { location: 'x' } },
        { token, name: 'get_weather' },
      ),
    )
    expect(response.status).toBe(403)
    expect(challengeOf(response)).toContain('scope="weather:read"')
  })
})

describe('A3: MCP_SERVER_URL without a path', () => {
  it('accepts aud without a trailing slash and advertises the resource without one', async () => {
    const rootApp = createTestApp(keys, { MCP_SERVER_URL: 'https://mcp.example.test' })
    const metadata = await rootApp.app.fetch(
      new Request('https://mcp.example.test/.well-known/oauth-protected-resource'),
    )
    expect(((await metadata.json()) as { resource: string }).resource).toBe(
      'https://mcp.example.test',
    )

    const token = await mintToken(keys, { audience: 'https://MCP.example.test' })
    const request = rpcRequest('tools/list', {}, { token })
    const response = await rootApp.app.fetch(new Request('https://mcp.example.test/', request))
    expect(response.status).toBe(200)
  })
})

describe('A5: per-tool scopes for 2025-era clients', () => {
  function legacyRequest(token: string, body: unknown, sessionId?: string): Request {
    return new Request(RESOURCE, {
      method: 'POST',
      headers: {
        host: 'mcp.example.test',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      },
      body: JSON.stringify(body),
    })
  }
  const saveNote = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'save_note', arguments: { title: 'x', body: 'y' } },
  }

  it('stateless fallback answers 403 insufficient_scope', async () => {
    const token = await mintToken(keys, { scope: 'notes:read' })
    const response = await app.app.fetch(legacyRequest(token, saveNote))
    expect(response.status).toBe(403)
    expect(challengeOf(response)).toContain('error="insufficient_scope"')
    expect(challengeOf(response)).toContain('scope="notes:write"')
    expect(challengeOf(response)).toContain(`resource_metadata="${PRM_URL}"`)
  })

  it('sessionful mode answers 403 insufficient_scope inside a session', async () => {
    const sessionful = createTestApp(
      keys,
      { LEGACY_CLIENTS: 'sessionful' },
      { allowSessionful: true },
    )
    const token = await mintToken(keys, { scope: 'notes:read' })
    const opened = await sessionful.app.fetch(
      legacyRequest(token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'c', version: '1' },
        },
      }),
    )
    const sessionId = opened.headers.get('mcp-session-id') ?? ''
    await opened.body?.cancel()
    const response = await sessionful.app.fetch(legacyRequest(token, saveNote, sessionId))
    expect(response.status).toBe(403)
    expect(challengeOf(response)).toContain('error="insufficient_scope"')
    expect(challengeOf(response)).toContain('scope="notes:write"')
    await sessionful.close()
  })
})
