import { OAuthError } from '@modelcontextprotocol/server'
import { generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  createJwtVerifier,
  discoverJwksUri,
  metadataUrls,
  scopesOf,
  subjectOf,
} from '../../src/auth/jwt-verifier.ts'
import { createKeys, ISSUER, mintToken, RESOURCE, type TestKeys } from '../helpers.ts'

let keys: TestKeys
let verifier: ReturnType<typeof createJwtVerifier>

beforeAll(async () => {
  keys = await createKeys()
  verifier = createJwtVerifier({
    issuer: ISSUER,
    resource: new URL(RESOURCE),
    jwks: keys.jwks,
    algorithms: ['ES256', 'RS256'],
    clockToleranceSeconds: 0,
  })
})

async function rejection(token: string): Promise<OAuthError> {
  const error = await verifier.verifyAccessToken(token).then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(OAuthError)
  return error as OAuthError
}

describe('createJwtVerifier', () => {
  it('accepts a valid token and maps claims', async () => {
    const info = await verifier.verifyAccessToken(await mintToken(keys, { scope: 'notes:read' }))
    expect(info.scopes).toEqual(['notes:read'])
    expect(info.clientId).toBe('test-client')
    expect(info.resource?.href).toBe(RESOURCE)
    expect(info.expiresAt).toBeGreaterThan(Date.now() / 1000)
    expect(subjectOf(info)).toBe('alice')
  })

  it('accepts an audience array that contains this resource', async () => {
    const token = await mintToken(keys, { audience: ['https://other.example/api', RESOURCE] })
    await expect(verifier.verifyAccessToken(token)).resolves.toBeDefined()
  })

  it('rejects tokens for another resource (no token passthrough)', async () => {
    const error = await rejection(await mintToken(keys, { audience: 'https://other.example/mcp' }))
    expect(error.code).toBe('invalid_token')
    expect(error.message).toMatch(/aud/)
  })

  it('rejects the wrong issuer', async () => {
    expect(
      (await rejection(await mintToken(keys, { issuer: 'https://evil.example/' }))).message,
    ).toMatch(/iss/)
  })

  it('rejects expired tokens', async () => {
    const error = await rejection(
      await mintToken(keys, { expiresIn: Math.floor(Date.now() / 1000) - 60 }),
    )
    expect(error.message).toMatch(/expired/)
  })

  it('rejects tokens without sub', async () => {
    expect((await rejection(await mintToken(keys, { sub: undefined }))).message).toMatch(/sub/)
  })

  it('rejects a token signed by another key', async () => {
    const other = await generateKeyPair('ES256')
    await rejection(await mintToken(keys, { key: other.privateKey }))
  })

  it('rejects HMAC and unsigned tokens', async () => {
    const hs = await new SignJWT({ scope: 'notes:read' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setSubject('alice')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a-shared-secret-that-is-long-enough!'))
    await rejection(hs)
    const header = btoa(JSON.stringify({ alg: 'none' })).replace(/=+$/, '')
    const body = btoa(
      JSON.stringify({ iss: ISSUER, aud: RESOURCE, sub: 'a', exp: 9999999999 }),
    ).replace(/=+$/, '')
    await rejection(`${header}.${body}.`)
  })

  it('refuses to be configured with only symmetric algorithms', () => {
    expect(() =>
      createJwtVerifier({
        issuer: ISSUER,
        resource: new URL(RESOURCE),
        jwks: keys.jwks,
        algorithms: ['HS256'],
      }),
    ).toThrow()
  })
})

describe('scopesOf', () => {
  it('reads scope, scp and permissions claims', () => {
    expect(scopesOf({ scope: 'a b  a' })).toEqual(['a', 'b'])
    expect(scopesOf({ scp: ['a', 'b'] })).toEqual(['a', 'b'])
    expect(scopesOf({ permissions: ['x'] })).toEqual(['x'])
    expect(scopesOf({})).toEqual([])
  })

  it('merges scope, scp and permissions when several are present (Auth0 RBAC)', () => {
    expect(
      scopesOf({ scope: 'openid profile', permissions: ['notes:write', 'weather:read'] }),
    ).toEqual(['openid', 'profile', 'notes:write', 'weather:read'])
    expect(scopesOf({ scope: 'a', scp: 'b c', permissions: ['a', 'd'] })).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
  })

  it('ignores non-string entries', () => {
    expect(scopesOf({ scp: ['a', 1, null, ''], permissions: 'x' })).toEqual(['a', 'x'])
  })
})

describe('metadataUrls', () => {
  it('follows the MCP discovery order for an issuer with a path', () => {
    expect(metadataUrls('https://idp.example.com/realms/acme').map(String)).toEqual([
      'https://idp.example.com/.well-known/oauth-authorization-server/realms/acme',
      'https://idp.example.com/.well-known/openid-configuration/realms/acme',
      'https://idp.example.com/realms/acme/.well-known/openid-configuration',
    ])
  })

  it('tries RFC 8414 first for an issuer without a path', () => {
    expect(metadataUrls('https://tenant.auth0.com/').map(String)).toEqual([
      'https://tenant.auth0.com/.well-known/oauth-authorization-server',
      'https://tenant.auth0.com/.well-known/openid-configuration',
    ])
  })
})

describe('discoverJwksUri', () => {
  it('does not follow redirects, using a mode the Workers runtime accepts', async () => {
    const modes: unknown[] = []
    const redirecting: typeof fetch = async (_input, init) => {
      modes.push(init?.redirect)
      return new Response(null, { status: 302, headers: { location: 'https://other.example/' } })
    }
    await expect(discoverJwksUri(ISSUER, redirecting)).rejects.toThrow('HTTP 302')
    // `redirect: 'error'` throws on Workers, which broke discovery there.
    expect(modes).toEqual(['manual', 'manual'])
  })
})
