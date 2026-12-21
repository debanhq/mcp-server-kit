/**
 * An outage of the authorization server's JWKS endpoint is a server-side problem: answer 503
 * (retryable, no WWW-Authenticate) instead of 401 invalid_token, which would send clients into
 * a pointless re-authorization loop.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../../src/config.ts'
import { buildApp } from '../../src/http/build.ts'
import { MemoryNotesStore } from '../../src/storage/notes-store.ts'
import { createKeys, ISSUER, mintToken, RESOURCE, rpcRequest, type TestKeys } from '../helpers.ts'

let keys: TestKeys
let server: Server
let base: string
let mode: 'ok' | 'error' | 'garbage' = 'ok'

beforeAll(async () => {
  keys = await createKeys()
  server = createServer((_req, res) => {
    if (mode === 'ok') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(keys.jwks))
    } else if (mode === 'error') {
      res.writeHead(500).end('upstream down')
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }).end('<html>not json')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

function appWithJwks(jwksUrl: string) {
  return buildApp({
    config: loadConfig({ MCP_SERVER_URL: RESOURCE, AUTH_ISSUER: ISSUER, AUTH_JWKS_URL: jwksUrl }),
    notes: new MemoryNotesStore(),
  }).app
}

describe('remote JWKS', () => {
  it('verifies tokens with keys fetched from AUTH_JWKS_URL', async () => {
    mode = 'ok'
    const response = await appWithJwks(`${base}/jwks`).fetch(
      rpcRequest('tools/list', {}, { token: await mintToken(keys) }),
    )
    expect(response.status).toBe(200)
  })

  it.each([
    ['answers HTTP 500', 'error' as const],
    ['answers invalid JSON', 'garbage' as const],
  ])('JWKS endpoint that %s gives 503, not 401', async (_name, failure) => {
    mode = failure
    const response = await appWithJwks(`${base}/jwks-${failure}`).fetch(
      rpcRequest('tools/list', {}, { token: await mintToken(keys) }),
    )
    expect(response.status).toBe(503)
    expect(response.headers.get('www-authenticate')).toBeNull()
    expect(response.headers.get('retry-after')).toBe('30')
    expect(await response.json()).toMatchObject({ error: 'temporarily_unavailable' })
  })

  it('unreachable JWKS endpoint gives 503, not 401', async () => {
    const response = await appWithJwks('http://127.0.0.1:9/jwks').fetch(
      rpcRequest('tools/list', {}, { token: await mintToken(keys) }),
    )
    expect(response.status).toBe(503)
  })

  it('a token signed by an unknown key is still 401 invalid_token', async () => {
    mode = 'ok'
    const other = await createKeys()
    const response = await appWithJwks(`${base}/jwks-ok2`).fetch(
      rpcRequest('tools/list', {}, { token: await mintToken(other) }),
    )
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('invalid_token')
  })
})
