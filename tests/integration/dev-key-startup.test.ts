/**
 * The local dev key (or the local dev issuer) must never serve production. Both entry points are
 * started here the way a deployment starts them, after following the dev setup and then changing
 * the URLs: `AUTH_JWKS` still holds the dev key.
 */
import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { type WorkerEnv } from '../../src/worker.ts'
import { createKeys, mintToken, rpcRequest, type TestKeys } from '../helpers.ts'

const PUBLIC = {
  MCP_SERVER_URL: 'https://mcp.example.test/mcp',
  AUTH_ISSUER: 'https://auth.example.test/',
}
const LOCAL_ISSUER = 'http://localhost:8787/dev-issuer'
const LOCAL_URL = 'http://localhost:8787/mcp'

/** Start `src/node.ts`; resolves once it either listens or exits. */
function startNode(env: Record<string, string>): Promise<{ listening: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/node.ts'], {
      env: { PATH: process.env.PATH, PORT: '0', ...env },
    })
    let output = ''
    const onData = (chunk: Buffer) => {
      output += chunk.toString()
      if (output.includes('MCP server listening')) {
        child.kill()
        resolve({ listening: true, output })
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', () => resolve({ listening: false, output }))
  })
}

async function refusedCases(keys: TestKeys): Promise<[string, Record<string, string>, RegExp][]> {
  const jwks = JSON.stringify(keys.jwks)
  return [
    ['a leftover dev key', { ...PUBLIC, AUTH_JWKS: jwks }, /AUTH_JWKS is set/],
    [
      'a leftover dev key with NODE_ENV=production',
      { ...PUBLIC, MCP_SERVER_URL: LOCAL_URL, NODE_ENV: 'production', AUTH_JWKS: jwks },
      /AUTH_JWKS is set/,
    ],
    ['the local dev issuer', { ...PUBLIC, AUTH_ISSUER: LOCAL_ISSUER }, /AUTH_ISSUER is a local/],
  ]
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Node entry: production refuses the dev key and a local issuer', () => {
  it.each([0, 1, 2])('case %i', async (index) => {
    const entry = (await refusedCases(await createKeys()))[index]
    if (!entry) throw new Error('missing case')
    const [, env, reason] = entry
    const { listening, output } = await startNode(env)
    expect(listening).toBe(false)
    expect(output).toMatch(reason)
  })

  it('still starts for local development with the dev key', async () => {
    const keys = await createKeys()
    const { listening } = await startNode({
      MCP_SERVER_URL: LOCAL_URL,
      AUTH_ISSUER: LOCAL_ISSUER,
      AUTH_JWKS: JSON.stringify(keys.jwks),
    })
    expect(listening).toBe(true)
  })
})

describe('Worker entry: production refuses the dev key and a local issuer', () => {
  it('does not accept a token signed with a leftover dev key', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const keys = await createKeys()
    const env = { ...PUBLIC, AUTH_JWKS: JSON.stringify(keys.jwks), NOTES: {} }
    const token = await mintToken(keys, { sub: 'victim-user' })
    const response = await worker.fetch(
      rpcRequest('tools/list', {}, { token }),
      env as unknown as WorkerEnv,
    )
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: 'server_misconfigured' })
    expect(String(log.mock.calls[0]?.[0])).toMatch(/AUTH_JWKS is set/)
  })

  it('refuses the local dev issuer', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = { ...PUBLIC, AUTH_ISSUER: LOCAL_ISSUER, NOTES: {} }
    const response = await worker.fetch(rpcRequest('tools/list'), env as unknown as WorkerEnv)
    expect(response.status).toBe(500)
    expect(String(log.mock.calls[0]?.[0])).toMatch(/AUTH_ISSUER is a local/)
  })
})
