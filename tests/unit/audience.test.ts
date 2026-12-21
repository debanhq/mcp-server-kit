import { beforeAll, describe, expect, it } from 'vitest'
import { createJwtVerifier } from '../../src/auth/jwt-verifier.ts'
import { canonicalResourceUrl } from '../../src/config.ts'
import { createKeys, ISSUER, mintToken, type TestKeys } from '../helpers.ts'

let keys: TestKeys

beforeAll(async () => {
  keys = await createKeys()
})

function verifierFor(resource: string) {
  return createJwtVerifier({
    issuer: ISSUER,
    resource: canonicalResourceUrl(resource),
    jwks: keys.jwks,
    algorithms: ['ES256'],
  })
}

async function accepts(resource: string, audience: string | string[]): Promise<boolean> {
  const token = await mintToken(keys, { audience })
  return verifierFor(resource)
    .verifyAccessToken(token)
    .then(
      () => true,
      () => false,
    )
}

describe('audience matching (RFC 8707 resource identifier)', () => {
  it.each([
    // MCP_SERVER_URL without a path: IdPs are usually configured without a trailing slash
    ['https://mcp.example.com', 'https://mcp.example.com'],
    ['https://mcp.example.com', 'https://mcp.example.com/'],
    ['https://mcp.example.com/', 'https://mcp.example.com'],
    // one trailing slash on either side
    ['https://mcp.example.com/mcp', 'https://mcp.example.com/mcp/'],
    ['https://mcp.example.com/mcp/', 'https://mcp.example.com/mcp'],
    // scheme and host are case-insensitive, default port is implied
    ['https://mcp.example.com/mcp', 'https://MCP.Example.COM/mcp'],
    ['https://MCP.example.com/mcp', 'https://mcp.example.com/mcp'],
    ['https://mcp.example.com/mcp', 'HTTPS://mcp.example.com:443/mcp'],
    // fragment is not part of the identifier
    ['https://mcp.example.com/mcp', 'https://mcp.example.com/mcp#x'],
    // audience arrays
    ['https://mcp.example.com/mcp', ['api://other', 'https://mcp.example.com/mcp/']],
  ])('resource %s accepts aud %j', async (resource, audience) => {
    expect(await accepts(resource, audience)).toBe(true)
  })

  it.each([
    ['https://mcp.example.com/mcp', 'https://mcp.example.com/MCP'], // path is case-sensitive
    ['https://mcp.example.com/mcp', 'https://mcp.example.com/mcp/extra'],
    ['https://mcp.example.com/mcp', 'https://mcp.example.com'],
    ['https://mcp.example.com/mcp', 'http://mcp.example.com/mcp'],
    ['https://mcp.example.com/mcp', 'https://mcp.example.com:8443/mcp'],
    ['https://mcp.example.com/mcp', 'https://evil.example.com/mcp'],
    ['https://mcp.example.com/mcp', 'https://mcp.example.com/mcp?x=1'],
    ['https://mcp.example.com/mcp', 'mcp.example.com/mcp'],
    ['https://mcp.example.com', 'https://mcp.example.com/mcp'],
    // only ONE trailing slash is ignored
    ['https://mcp.example.com/mcp', 'https://mcp.example.com/mcp//'],
    ['https://mcp.example.com/mcp//', 'https://mcp.example.com/mcp'],
  ])('resource %s rejects aud %j', async (resource, audience) => {
    expect(await accepts(resource, audience)).toBe(false)
  })
})

describe('canonicalResourceUrl', () => {
  it('normalizes host case, default port, fragment and the trailing slash', () => {
    expect(canonicalResourceUrl('HTTPS://MCP.Example.com:443/mcp/#frag').href).toBe(
      'https://mcp.example.com/mcp',
    )
  })
})
