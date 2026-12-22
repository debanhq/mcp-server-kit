/**
 * Authentication on the real Workers runtime (workerd via `wrangler dev`) with the default
 * configuration from wrangler.jsonc: no `AUTH_JWKS_URL`, so the server discovers the key set
 * from the authorization server's metadata (RFC 8414 / OpenID Connect discovery) on the first
 * request with a token.
 *
 * Unit tests run on Node, whose `fetch` accepts options workerd rejects, and the conformance
 * suite runs with authentication disabled. That is how `redirect: 'error'` (rejected by
 * workerd) broke every authenticated request on Workers with a 503 without any test noticing.
 * A local stub stands in for the authorization server; nothing external is contacted.
 *
 * Run: `npm run test:workers`.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const signing = await generateKeyPair('ES256')
const publicJwk = {
  ...(await exportJWK(signing.publicKey)),
  kid: 'smoke',
  alg: 'ES256',
  use: 'sig',
}
/** Paths the fake authorization server was asked for. */
const hits: string[] = []
let origin = ''

function json(response: ServerResponse, status: number, payload: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
}

// `<origin>/tenant` serves RFC 8414 metadata (path inserted); `<origin>/redirecting` answers
// every metadata URL with a redirect to a document that would work if it were followed.
const authorizationServer = createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname
  hits.push(path)
  if (path === '/.well-known/oauth-authorization-server/tenant') {
    return json(response, 200, { issuer: `${origin}/tenant`, jwks_uri: `${origin}/jwks` })
  }
  if (path.endsWith('/redirecting') || path.startsWith('/redirecting/')) {
    response.writeHead(302, { location: `${origin}/redirect-target` }).end()
    return
  }
  if (path === '/redirect-target') {
    return json(response, 200, { issuer: `${origin}/redirecting`, jwks_uri: `${origin}/jwks` })
  }
  if (path === '/jwks') return json(response, 200, { keys: [publicJwk] })
  json(response, 404, {})
})

let failed = false
function check(condition: unknown, message: string) {
  if (condition) {
    console.info(`  ✓ ${message}`)
  } else {
    failed = true
    console.error(`  ✗ ${message}`)
  }
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

const workers: ChildProcess[] = []
let log = ''
const dir = mkdtempSync(join(tmpdir(), 'mcp-workers-auth-'))

/**
 * wrangler.jsonc as shipped, copied to a temporary directory so that a local `.dev.vars`
 * (written by `npm run setup`, with an inline dev key) cannot change the configuration under
 * test. Only `main` is made absolute.
 */
function shippedConfig(): string {
  const main = resolve('src/worker.ts')
  const source = readFileSync('wrangler.jsonc', 'utf8').replace(
    '"main": "src/worker.ts"',
    `"main": ${JSON.stringify(main)}`,
  )
  if (!source.includes(main)) throw new Error('Cannot find "main" in wrangler.jsonc')
  if (/^\s*"AUTH_JWKS(_URL)?"/m.test(source)) {
    throw new Error('wrangler.jsonc sets AUTH_JWKS or AUTH_JWKS_URL; this test needs discovery')
  }
  const path = join(dir, 'wrangler.jsonc')
  writeFileSync(path, source)
  return path
}

/** `wrangler dev` on a free port with wrangler.jsonc plus the given vars. */
async function startWorker(issuer: string) {
  const port = await freePort()
  const base = `http://localhost:${port}`
  const child = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--config',
      shippedConfig(),
      '--persist-to',
      join(dir, `state-${port}`),
      '--port',
      String(port),
      '--var',
      `MCP_SERVER_URL:${base}/mcp`,
      '--var',
      `AUTH_ISSUER:${issuer}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  )
  workers.push(child)
  child.stdout?.on('data', (chunk) => (log += chunk))
  child.stderr?.on('data', (chunk) => (log += chunk))
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const ready = await fetch(`${base}/healthz`).catch(() => undefined)
    if (ready) break
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  return {
    base,
    async stop() {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGTERM')
      await exited
    },
  }
}

function accessToken(base: string, issuer: string): Promise<string> {
  return new SignJWT({ client_id: 'smoke-client', scope: 'weather:read notes:read' })
    .setProtectedHeader({ alg: 'ES256', kid: 'smoke', typ: 'at+jwt' })
    .setIssuer(issuer)
    .setAudience(`${base}/mcp`)
    .setSubject('user-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(signing.privateKey)
}

async function listTools(base: string, token: string) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/list',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'workers-auth-smoke', version: '1.0.0' },
        },
      },
    }),
  })
  return { status: response.status, retryAfter: response.headers.get('retry-after') }
}

try {
  await new Promise<void>((resolve) => authorizationServer.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(authorizationServer.address() as AddressInfo).port}`

  console.info('Workers runtime, default auth configuration (no AUTH_JWKS_URL):')
  const issuer = `${origin}/tenant`
  const worker = await startWorker(issuer)
  const accepted = await listTools(worker.base, await accessToken(worker.base, issuer))
  check(accepted.status === 200, `a valid access token is accepted (${accepted.status})`)
  check(
    hits.includes('/.well-known/oauth-authorization-server/tenant') && hits.includes('/jwks'),
    'the key set was discovered from the RFC 8414 metadata',
  )
  const forged = await listTools(worker.base, `${await accessToken(worker.base, issuer)}x`)
  check(
    forged.status === 401,
    `a token with a bad signature is refused with 401 (${forged.status})`,
  )
  await worker.stop()

  console.info('An authorization server whose metadata redirects:')
  const redirectingIssuer = `${origin}/redirecting`
  const redirecting = await startWorker(redirectingIssuer)
  const refused = await listTools(
    redirecting.base,
    await accessToken(redirecting.base, redirectingIssuer),
  )
  check(
    refused.status === 503 && refused.retryAfter !== null,
    `the request fails with 503 + Retry-After, not 401 (${refused.status})`,
  )
  check(!hits.includes('/redirect-target'), 'the redirect was not followed')
  await redirecting.stop()
} catch (error) {
  failed = true
  console.error(error)
} finally {
  if (failed) console.error(log.split('\n').slice(-40).join('\n'))
  for (const child of workers) child.kill('SIGTERM')
  authorizationServer.close()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
