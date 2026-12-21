/**
 * End to end with the official MCP TypeScript client: version negotiation for the current and
 * the two previous protocol revisions, through the real HTTP app (Hono `fetch`).
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  createKeys,
  createTestApp,
  mintToken,
  RESOURCE,
  type TestApp,
  type TestKeys,
} from '../helpers.ts'

let keys: TestKeys
let app: TestApp

beforeAll(async () => {
  keys = await createKeys()
  app = createTestApp(keys)
})

async function connect(supportedProtocolVersions?: string[]) {
  const token = await mintToken(keys)
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    // In-process: route the client's requests straight into the Hono app. A real network
    // request carries a Host header; add it here.
    fetch: async (input, init) => {
      const request = new Request(input, init)
      request.headers.set('host', new URL(RESOURCE).host)
      return app.app.fetch(request)
    },
  })
  const client = new Client(
    { name: 'kit-test', version: '1.0.0' },
    // `auto` probes with server/discover and falls back to initialize for older servers.
    supportedProtocolVersions
      ? { supportedProtocolVersions }
      : { versionNegotiation: { mode: 'auto' } },
  )
  await client.connect(transport)
  return client
}

describe.each([
  ['2026-07-28', undefined],
  ['2025-11-25', ['2025-11-25']],
  ['2025-06-18', ['2025-06-18']],
])('official client negotiating %s', (version, supported) => {
  it('lists and calls tools', async () => {
    const client = await connect(supported)
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe(version)
      const { tools } = await client.listTools()
      expect(tools.map((tool) => tool.name)).toContain('convert_units')
      const result = await client.callTool({
        name: 'convert_units',
        arguments: { value: 5, from: 'km', to: 'm' },
      })
      expect(result.structuredContent).toMatchObject({ value: 5000 })
    } finally {
      await client.close()
    }
  })
})
