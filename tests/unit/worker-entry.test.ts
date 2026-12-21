import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { type WorkerEnv } from '../../src/worker.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Worker entry', () => {
  it('answers 500 server_misconfigured (and logs why) when vars are invalid', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = { MCP_SERVER_URL: 'not a url', NOTES: {} } as unknown as WorkerEnv
    const response = await worker.fetch(new Request('https://mcp.example.com/mcp'), env)
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: 'server_misconfigured' })
    expect(String(log.mock.calls[0]?.[0])).toMatch(/MCP_SERVER_URL/)
  })

  it('answers 500 server_misconfigured for LEGACY_CLIENTS=sessionful', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = {
      MCP_SERVER_URL: 'https://mcp.example.com/mcp',
      AUTH_ISSUER: 'https://auth.example.com/',
      LEGACY_CLIENTS: 'sessionful',
      NOTES: {},
    } as unknown as WorkerEnv
    const response = await worker.fetch(new Request('https://mcp.example.com/mcp'), env)
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: 'server_misconfigured' })
    expect(String(log.mock.calls[0]?.[0])).toMatch(/LEGACY_CLIENTS=sessionful/)
  })
})
