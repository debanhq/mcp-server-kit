import { inputRequired, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createMcpApp } from '../../src/http/app.ts'
import { createSessionfulLegacyHandler } from '../../src/http/legacy-sessions.ts'
import { RESOURCE } from '../helpers.ts'

const host = new URL(RESOURCE).host
const factory = () => new McpServer({ name: 't', version: '1' }, { capabilities: { tools: {} } })

function legacyPost(body: unknown, sessionId?: string): Request {
  return new Request(RESOURCE, {
    method: 'POST',
    headers: {
      host,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-11-25' } : {}),
    },
    body: JSON.stringify(body),
  })
}

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'c', version: '1' },
  },
}

describe('unexpected errors on /mcp', () => {
  it('answer a JSON-RPC 2.0 error object', async () => {
    const { app } = createMcpApp({
      serverFactory: factory,
      resourceUrl: new URL(RESOURCE),
      allowedHosts: [new URL(RESOURCE).hostname],
      allowedOrigins: [],
      auth: false,
      onError: () => undefined,
      legacy: {
        fetch: () => Promise.reject(new Error('boom')),
        close: async () => undefined,
      },
    })
    const response = await app.fetch(legacyPost(initialize))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32603, message: 'Internal error' },
    })
  })
})

describe('sessionful legacy handler', () => {
  it('closes idle sessions on any later request, not only when a new session starts', async () => {
    let now = 0
    const handler = createSessionfulLegacyHandler(factory, { idleTimeoutMs: 1000, now: () => now })
    const opened = await handler.fetch(legacyPost(initialize), { parsedBody: initialize })
    const sessionId = opened.headers.get('mcp-session-id') ?? ''
    expect(sessionId).not.toBe('')

    now = 5000
    // A request for an unrelated, unknown session triggers the sweep.
    await handler.fetch(legacyPost({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'unknown'), {
      parsedBody: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(handler.size?.()).toBe(0)
    await handler.close()
  })
})

describe('2025-era clients on the stateless fallback', () => {
  it('a tool that needs user input fails fast instead of hanging', async () => {
    const { app } = createMcpApp({
      serverFactory: () => {
        const server = new McpServer({ name: 't', version: '1' }, { capabilities: { tools: {} } })
        server.registerTool('ask_name', { inputSchema: z.object({}) }, async (_args, ctx) => {
          if (ctx.mcpReq.inputResponses) return { content: [{ type: 'text', text: 'thanks' }] }
          return inputRequired({
            inputRequests: {
              name: inputRequired.elicit({
                message: 'Your name?',
                requestedSchema: { type: 'object', properties: { name: { type: 'string' } } },
              }),
            },
          })
        })
        return server
      },
      resourceUrl: new URL(RESOURCE),
      allowedHosts: [new URL(RESOURCE).hostname],
      allowedOrigins: [],
      auth: false,
      onError: () => undefined,
    })
    const started = Date.now()
    const response = await app.fetch(
      new Request(RESOURCE, {
        method: 'POST',
        headers: {
          host,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'ask_name', arguments: {} },
        }),
      }),
    )
    const body = await response.text()
    expect(Date.now() - started).toBeLessThan(1000)
    expect(body).toContain('"isError":true')
    expect(body).toContain('cannot receive server-to-client requests')
  })
})
