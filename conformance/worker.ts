/**
 * Conformance fixture on Cloudflare Workers (workerd), served by the kit's HTTP stack with the
 * same options as the production Worker: stateless 2025-era fallback, no shared memory.
 * Started by `npm run conformance -- --target worker` through `wrangler dev`.
 */
import { createMcpApp, type McpApp } from '../src/http/app.ts'
import { createMcpServer, setNotifier } from './fixture.ts'

const LOCALHOST = ['localhost', '127.0.0.1', '[::1]']
let instance: McpApp | undefined

export default {
  fetch(request: Request): Response | Promise<Response> {
    if (!instance) {
      const url = new URL(request.url)
      instance = createMcpApp({
        serverFactory: () => createMcpServer(),
        resourceUrl: new URL(`http://localhost:${url.port}/mcp`),
        allowedHosts: LOCALHOST,
        allowedOrigins: LOCALHOST,
        auth: false,
        legacy: 'stateless',
        // Negative scenarios deliberately send invalid requests; keep the output readable.
        onError: () => undefined,
      })
      setNotifier(instance.mcp.notify)
    }
    return instance.app.fetch(request)
  },
}
