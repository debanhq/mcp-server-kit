import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkWorkerConfig, stripJsonc } from '../../scripts/worker-config.ts'

const ready = `{
  // comment with "quotes" and https://urls
  "name": "x", /* block */
  "kv_namespaces": [{ "binding": "NOTES", "id": "0123abcd" }],
  "vars": {
    "MCP_SERVER_URL": "https://mcp.acme.dev/mcp",
    "AUTH_ISSUER": "https://login.acme.dev/",
  },
}`

describe('checkWorkerConfig', () => {
  it('strips JSONC comments but not // inside strings', () => {
    expect(JSON.parse(stripJsonc(ready)).vars.MCP_SERVER_URL).toBe('https://mcp.acme.dev/mcp')
  })

  it('accepts a complete configuration', () => {
    expect(checkWorkerConfig(ready)).toEqual([])
  })

  it('flags the unchanged template', () => {
    const problems = checkWorkerConfig(readFileSync('wrangler.jsonc', 'utf8'))
    expect(problems.join('\n')).toMatch(/MCP_SERVER_URL still has the template value/)
    expect(problems.join('\n')).toMatch(/kv_namespaces NOTES/)
  })

  it('reports invalid variables with the runtime parser', () => {
    const broken = ready.replace('https://mcp.acme.dev/mcp', 'http://mcp.acme.dev/mcp')
    expect(checkWorkerConfig(broken).join('\n')).toMatch(/must use https/)
  })

  it('rejects inline AUTH_JWKS (the local dev key) before a deploy', () => {
    const withDevKey = ready.replace(
      '"AUTH_ISSUER": "https://login.acme.dev/",',
      '"AUTH_ISSUER": "https://login.acme.dev/", "AUTH_JWKS": "{\\"keys\\":[{\\"kty\\":\\"EC\\"}]}",',
    )
    expect(checkWorkerConfig(withDevKey).join('\n')).toMatch(/AUTH_JWKS is set/)
  })

  it('rejects LEGACY_CLIENTS=sessionful, which needs shared memory (Node only)', () => {
    const sessionful = ready.replace(
      '"AUTH_ISSUER": "https://login.acme.dev/",',
      '"AUTH_ISSUER": "https://login.acme.dev/", "LEGACY_CLIENTS": "sessionful",',
    )
    expect(checkWorkerConfig(sessionful).join('\n')).toMatch(/LEGACY_CLIENTS=sessionful/)
  })

  it('reads [env] overrides', () => {
    const withEnv = ready.replace(
      '"name": "x",',
      '"name": "x", "env": { "prod": { "vars": { "MCP_SERVER_URL": "notaurl" } } },',
    )
    expect(checkWorkerConfig(withEnv, 'prod').join('\n')).toMatch(/MCP_SERVER_URL/)
    expect(checkWorkerConfig(withEnv, 'staging')).toEqual([
      'No [env.staging] section in wrangler.jsonc',
    ])
  })
})
