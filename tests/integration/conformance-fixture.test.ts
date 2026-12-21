/**
 * The conformance runner starts the Node fixture with LEGACY=stateless and LEGACY=sessionful.
 * Guard that the variable really selects the mode, so the two targets test different code.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

let child: ChildProcess | undefined

afterEach(() => {
  child?.kill('SIGTERM')
  child = undefined
})

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

async function startFixture(legacy: string): Promise<string> {
  const port = await freePort()
  child = spawn(process.execPath, ['--import', 'tsx', 'conformance/everything-server.ts'], {
    env: { ...process.env, PORT: String(port), LEGACY: legacy },
    stdio: 'ignore',
  })
  const url = `http://localhost:${port}/mcp`
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(url)
      return url
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  throw new Error('fixture did not start')
}

async function initialize(url: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    }),
  })
}

describe('conformance fixture LEGACY switch', () => {
  it('stateless: initialize issues no Mcp-Session-Id', async () => {
    const response = await initialize(await startFixture('stateless'))
    expect(response.status).toBe(200)
    expect(response.headers.get('mcp-session-id')).toBeNull()
    await response.body?.cancel()
  })

  it('sessionful: initialize issues an Mcp-Session-Id', async () => {
    const response = await initialize(await startFixture('sessionful'))
    expect(response.status).toBe(200)
    expect(response.headers.get('mcp-session-id')).toMatch(/\S+/)
    await response.body?.cancel()
  })
})
