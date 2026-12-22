import { describe, expect, it } from 'vitest'
import { ConfigError, canonicalResourceUrl, configWarnings, loadConfig } from '../../src/config.ts'

const base = {
  MCP_SERVER_URL: 'https://mcp.example.com/mcp',
  AUTH_ISSUER: 'https://auth.example.com/',
}

describe('loadConfig', () => {
  it('applies defaults', () => {
    const config = loadConfig(base)
    expect(config.resourceUrl.href).toBe('https://mcp.example.com/mcp')
    // No AUTH_JWKS_URL: jwks_uri is discovered from the issuer metadata at runtime.
    expect(config.auth.jwksUrl).toBeUndefined()
    expect(config.auth.authorizationServers).toEqual(['https://auth.example.com/'])
    expect(config.allowedHosts).toEqual(['mcp.example.com'])
    expect(config.allowedOrigins).toEqual([])
    expect(config.legacyClients).toBe('stateless')
  })

  it('normalizes the canonical resource URI', () => {
    expect(canonicalResourceUrl('https://mcp.example.com/mcp/#frag').href).toBe(
      'https://mcp.example.com/mcp',
    )
  })

  it('parses lists', () => {
    const config = loadConfig({
      ...base,
      ALLOWED_ORIGINS: 'app.example.com, Other.example.com',
      AUTH_AUTHORIZATION_SERVERS: 'https://a.example.com,https://b.example.com',
    })
    expect(config.allowedOrigins).toEqual(['app.example.com', 'other.example.com'])
    expect(config.auth.authorizationServers).toHaveLength(2)
  })

  it('requires https outside localhost', () => {
    expect(() => loadConfig({ ...base, MCP_SERVER_URL: 'http://mcp.example.com/mcp' })).toThrow(
      ConfigError,
    )
    expect(() =>
      loadConfig({
        MCP_SERVER_URL: 'http://localhost:8787/mcp',
        AUTH_ISSUER: 'http://localhost:9000',
      }),
    ).not.toThrow()
  })

  it('reports missing variables', () => {
    expect(() => loadConfig({})).toThrow(/MCP_SERVER_URL/)
  })

  it('refuses private keys in AUTH_JWKS', () => {
    const jwks = JSON.stringify({
      keys: [{ kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'secret' }],
    })
    expect(() => loadConfig({ ...base, AUTH_JWKS: jwks })).toThrow(/public keys/)
  })
})

describe('loopback hosts', () => {
  it('accepts every loopback name when MCP_SERVER_URL is local', () => {
    const config = loadConfig({
      MCP_SERVER_URL: 'http://localhost:8787/mcp',
      AUTH_ISSUER: 'http://localhost:8787/dev-issuer',
    })
    expect(config.allowedHosts).toEqual(expect.arrayContaining(['localhost', '127.0.0.1', '[::1]']))
  })

  it('does not add loopback names for a public MCP_SERVER_URL', () => {
    expect(loadConfig(base).allowedHosts).toEqual(['mcp.example.com'])
  })
})

describe('configWarnings', () => {
  const jwks = JSON.stringify({ keys: [{ kty: 'EC', kid: 'dev-1' }] })
  const local = {
    MCP_SERVER_URL: 'http://localhost:8787/mcp',
    AUTH_ISSUER: 'http://localhost:8787/dev-issuer',
  }

  it('is silent for the local dev setup and when AUTH_JWKS is unset', () => {
    expect(configWarnings(loadConfig({ ...local, AUTH_JWKS: jwks }))).toEqual([])
    expect(configWarnings(loadConfig(base))).toEqual([])
  })

  it('flags inline keys once the URL or the issuer is not local', () => {
    for (const overrides of [
      { MCP_SERVER_URL: base.MCP_SERVER_URL },
      { AUTH_ISSUER: base.AUTH_ISSUER },
    ]) {
      const config = loadConfig({ ...local, ...overrides, AUTH_JWKS: jwks })
      expect(configWarnings(config)).toEqual([expect.stringContaining('AUTH_JWKS is set')])
    }
  })
})
