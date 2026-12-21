/**
 * Streamable HTTP transport requirements (J0 checklist T1–T8), exercised against the real app.
 */
import { McpServer } from '@modelcontextprotocol/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createMcpApp } from '../../src/http/app.ts'
import {
  createKeys,
  createTestApp,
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
let token: string

beforeAll(async () => {
  keys = await createKeys()
  app = createTestApp(keys)
  token = await mintToken(keys)
})

const host = new URL(RESOURCE).host

describe('T1: single POST endpoint', () => {
  it.each(['GET', 'DELETE'])('%s answers 405 with Allow: POST', async (method) => {
    const response = await app.app.fetch(new Request(RESOURCE, { method, headers: { host } }))
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('POST')
  })

  it('POST serves JSON-RPC', async () => {
    const response = await app.app.fetch(rpcRequest('tools/list', {}, { token }))
    expect(response.status).toBe(200)
  })

  it('rejects non-JSON bodies', async () => {
    const response = await app.app.fetch(
      new Request(RESOURCE, {
        method: 'POST',
        headers: { host, 'content-type': 'text/plain', authorization: `Bearer ${token}` },
        body: 'hello',
      }),
    )
    expect(response.status).toBe(415)
  })
})

describe('T2: server/discover and version checks', () => {
  it('server/discover works without a token', async () => {
    const response = await app.app.fetch(rpcRequest('server/discover'))
    expect(response.status).toBe(200)
    const result = resultOf(await readMessage(response))
    expect(result.supportedVersions).toContain('2026-07-28')
    expect(result.resultType).toBe('complete')
    expect(result._meta).toMatchObject({
      'io.modelcontextprotocol/serverInfo': { name: 'mcp-server-kit' },
    })
  })

  it('unsupported versions answer 400 UnsupportedProtocolVersion', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/list', {}, { token, version: '2099-01-01' }),
    )
    expect(response.status).toBe(400)
    const message = await readMessage(response)
    expect(message.error).toMatchObject({ code: -32022, data: { supported: ['2026-07-28'] } })
  })

  it('MCP-Protocol-Version header must match _meta', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/list', {}, { token, headers: { 'mcp-protocol-version': '2025-11-25' } }),
    )
    expect(response.status).toBe(400)
  })
})

describe('T3: Mcp-Method / Mcp-Name headers', () => {
  const call = { name: 'convert_units', arguments: { value: 1, from: 'km', to: 'm' } }

  it('rejects a method mismatch with -32020', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/call', call, {
        token,
        name: 'convert_units',
        headers: { 'mcp-method': 'tools/list' },
      }),
    )
    expect(response.status).toBe(400)
    expect((await readMessage(response)).error).toMatchObject({ code: -32020 })
  })

  it('rejects a name mismatch with -32020', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/call', call, { token, name: 'get_weather' }),
    )
    expect(response.status).toBe(400)
    expect((await readMessage(response)).error).toMatchObject({ code: -32020 })
  })

  it('accepts a base64-encoded Mcp-Name', async () => {
    const encoded = `=?base64?${btoa('convert_units')}?=`
    const response = await app.app.fetch(rpcRequest('tools/call', call, { token, name: encoded }))
    expect(response.status).toBe(200)
    expect(resultOf(await readMessage(response)).structuredContent).toMatchObject({ value: 1000 })
  })

  it('cannot smuggle another method behind an anonymous server/discover header', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/list', {}, { headers: { 'mcp-method': 'server/discover' } }),
    )
    expect(response.status).toBe(401)
  })
})

describe('T4: Origin and Host validation', () => {
  it('rejects a foreign Origin with 403', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/list', {}, { token, headers: { origin: 'https://evil.example' } }),
    )
    expect(response.status).toBe(403)
  })

  it('accepts an allowed Origin and reflects CORS', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/list', {}, { token, headers: { origin: 'https://app.example.test' } }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example.test')
  })

  it('rejects an unexpected Host (DNS rebinding) with 403', async () => {
    const response = await app.app.fetch(
      rpcRequest('tools/list', {}, { token, headers: { host: 'attacker.example' } }),
    )
    expect(response.status).toBe(403)
  })
})

describe('T5: result fields and caching', () => {
  it('tools/list carries resultType, ttlMs, cacheScope and a stable order', async () => {
    const first = resultOf(
      await readMessage(await app.app.fetch(rpcRequest('tools/list', {}, { token }))),
    )
    const second = resultOf(
      await readMessage(await app.app.fetch(rpcRequest('tools/list', {}, { token }))),
    )
    expect(first).toMatchObject({ resultType: 'complete', ttlMs: 300_000, cacheScope: 'public' })
    const names = (first.tools as { name: string }[]).map((tool) => tool.name)
    expect(names).toEqual(['convert_units', 'get_weather', 'save_note', 'list_notes'])
    expect((second.tools as { name: string }[]).map((tool) => tool.name)).toEqual(names)
  })

  it('per-user resources are cached privately', async () => {
    const saved = resultOf(
      await readMessage(
        await app.app.fetch(
          rpcRequest(
            'tools/call',
            { name: 'save_note', arguments: { title: 't', body: 'b' } },
            { token, name: 'save_note' },
          ),
        ),
      ),
    )
    const uri = (saved.structuredContent as { uri: string }).uri
    const read = resultOf(
      await readMessage(
        await app.app.fetch(rpcRequest('resources/read', { uri }, { token, name: uri })),
      ),
    )
    expect(read).toMatchObject({ resultType: 'complete', ttlMs: 30_000, cacheScope: 'private' })
  })
})

describe('T6: streaming responses and cancellation', () => {
  function streamingApp(onAbort: () => void) {
    const factory = () => {
      const server = new McpServer({ name: 's', version: '1' })
      server.registerTool('slow', { inputSchema: z.object({}) }, async (_args, ctx) => {
        await ctx.mcpReq.notify({
          method: 'notifications/progress',
          params: { progressToken: 'p', progress: 1 },
        })
        await new Promise<void>((resolve) => {
          ctx.mcpReq.signal.addEventListener('abort', () => {
            onAbort()
            resolve()
          })
          setTimeout(resolve, 2000)
        })
        return { content: [{ type: 'text', text: 'done' }] }
      })
      return server
    }
    return createMcpApp({
      serverFactory: factory,
      resourceUrl: new URL(RESOURCE),
      allowedHosts: [new URL(RESOURCE).hostname],
      allowedOrigins: [],
      auth: false,
    })
  }

  it('streams SSE with X-Accel-Buffering: no, and a client disconnect cancels the call', async () => {
    let aborted = false
    const { app: streaming, close } = streamingApp(() => {
      aborted = true
    })
    const controller = new AbortController()
    const request = rpcRequest('tools/call', { name: 'slow', arguments: {} }, { name: 'slow' })
    const response = await streaming.fetch(new Request(request, { signal: controller.signal }))
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    const reader = response.body?.getReader()
    await reader?.read()
    controller.abort()
    await reader?.cancel().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(aborted).toBe(true)
    await close()
  })
})

describe('T7: no sessions, state handles bound to the user', () => {
  it('does not issue Mcp-Session-Id on 2026-07-28', async () => {
    const response = await app.app.fetch(rpcRequest('tools/list', {}, { token }))
    expect(response.headers.get('mcp-session-id')).toBeNull()
  })

  it("a note id from one user does not grant access to another user's data", async () => {
    const alice = await mintToken(keys, { sub: 'alice-t7' })
    const bob = await mintToken(keys, { sub: 'bob-t7' })
    const saved = resultOf(
      await readMessage(
        await app.app.fetch(
          rpcRequest(
            'tools/call',
            { name: 'save_note', arguments: { title: 'secret', body: 'x' } },
            { token: alice, name: 'save_note' },
          ),
        ),
      ),
    )
    const uri = (saved.structuredContent as { uri: string }).uri

    const asBob = await readMessage(
      await app.app.fetch(rpcRequest('resources/read', { uri }, { token: bob, name: uri })),
    )
    expect(asBob.error).toMatchObject({ code: -32602 })

    const bobList = resultOf(
      await readMessage(
        await app.app.fetch(
          rpcRequest(
            'tools/call',
            { name: 'list_notes', arguments: {} },
            { token: bob, name: 'list_notes' },
          ),
        ),
      ),
    )
    expect(bobList.structuredContent).toEqual({ notes: [] })

    const asAlice = resultOf(
      await readMessage(
        await app.app.fetch(rpcRequest('resources/read', { uri }, { token: alice, name: uri })),
      ),
    )
    expect(JSON.stringify(asAlice.contents)).toContain('secret')
  })
})

describe('T8: 2025-era clients', () => {
  async function legacyInitialize(target: TestApp, version: string) {
    return target.app.fetch(
      new Request(RESOURCE, {
        method: 'POST',
        headers: {
          host,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: version,
            capabilities: {},
            clientInfo: { name: 'old', version: '1' },
          },
        }),
      }),
    )
  }

  it.each(['2025-06-18', '2025-11-25'])(
    'stateless fallback answers initialize for %s',
    async (version) => {
      const response = await legacyInitialize(app, version)
      expect(response.status).toBe(200)
      expect(resultOf(await readMessage(response)).protocolVersion).toBe(version)
    },
  )

  it('sessionful mode issues a session bound to the user', async () => {
    const sessionful = createTestApp(
      keys,
      { LEGACY_CLIENTS: 'sessionful' },
      { allowSessionful: true },
    )
    const response = await legacyInitialize(sessionful, '2025-11-25')
    const sessionId = response.headers.get('mcp-session-id')
    expect(sessionId).toBeTruthy()
    await response.text()

    const listAs = async (bearer: string) =>
      sessionful.app.fetch(
        new Request(RESOURCE, {
          method: 'POST',
          headers: {
            host,
            authorization: `Bearer ${bearer}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId ?? '',
            'mcp-protocol-version': '2025-11-25',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
        }),
      )
    expect((await listAs(token)).status).toBe(200)
    // Another user presenting the session id gets nothing.
    expect((await listAs(await mintToken(keys, { sub: 'mallory' }))).status).toBe(404)
    await sessionful.close()
  })

  it('reject mode refuses 2025-era clients', async () => {
    const strict = createTestApp(keys, { LEGACY_CLIENTS: 'reject' })
    const response = await legacyInitialize(strict, '2025-11-25')
    expect(response.status).toBe(400)
  })

  it('sessionful mode is refused on runtimes without shared memory', () => {
    expect(() => createTestApp(keys, { LEGACY_CLIENTS: 'sessionful' })).toThrow(/Node/)
  })
})
