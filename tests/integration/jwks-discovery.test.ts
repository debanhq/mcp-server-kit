/**
 * Without AUTH_JWKS_URL the server finds the key set the way OAuth clients do: `jwks_uri` from
 * the issuer's OIDC discovery document, falling back to RFC 8414 authorization server metadata.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../../src/config.ts'
import { buildApp } from '../../src/http/build.ts'
import { MemoryNotesStore } from '../../src/storage/notes-store.ts'
import { createKeys, mintToken, RESOURCE, rpcRequest, type TestKeys } from '../helpers.ts'

let keys: TestKeys
let server: Server
let base: string
const hits: string[] = []

beforeAll(async () => {
  keys = await createKeys()
  server = createServer((req, res) => {
    const path = req.url ?? ''
    hits.push(path)
    const json = (body: unknown) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (path === '/oidc/.well-known/openid-configuration') {
      return json({ issuer: `${base}/oidc`, jwks_uri: `${base}/oidc/certs` })
    }
    if (path === '/.well-known/oauth-authorization-server/as8414') {
      return json({ issuer: `${base}/as8414`, jwks_uri: `${base}/as8414/keys` })
    }
    if (path === '/mixup/.well-known/openid-configuration') {
      return json({ issuer: 'https://attacker.example', jwks_uri: `${base}/oidc/certs` })
    }
    if (path === '/oidc/certs' || path === '/as8414/keys') return json(keys.jwks)
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

async function call(issuer: string) {
  const app = buildApp({
    // The stub issuer is local, which a real server behind a public URL refuses.
    config: loadConfig(
      { MCP_SERVER_URL: RESOURCE, AUTH_ISSUER: issuer },
      { skipProductionChecks: true },
    ),
    notes: new MemoryNotesStore(),
  }).app
  return app.fetch(rpcRequest('tools/list', {}, { token: await mintToken(keys, { issuer }) }))
}

describe('JWKS discovery', () => {
  it('uses jwks_uri from OpenID Connect discovery', async () => {
    expect((await call(`${base}/oidc`)).status).toBe(200)
    expect(hits).toContain('/oidc/certs')
  })

  it('falls back to RFC 8414 metadata (path-inserted well-known URL)', async () => {
    expect((await call(`${base}/as8414`)).status).toBe(200)
    expect(hits).toContain('/as8414/keys')
  })

  it('refuses metadata whose issuer does not match AUTH_ISSUER (503, not 401)', async () => {
    expect((await call(`${base}/mixup`)).status).toBe(503)
  })

  it('answers 503 when no metadata can be found', async () => {
    expect((await call(`${base}/nothing`)).status).toBe(503)
  })
})
