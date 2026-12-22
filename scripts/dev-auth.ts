/**
 * Local development authorization: a throwaway signing key plus a token minter, so you can call
 * the server (curl, MCP Inspector, tests) without setting up an identity provider.
 *
 *   npm run setup                            # init, then write .env and .dev.vars
 *   npm run dev:auth -- init                 # create .dev/signing-key.json, print env vars
 *   npm run dev:auth -- token                # mint a 1h token for sub=dev-user with all scopes
 *   npm run dev:auth -- token --sub alice --scope "notes:read" --ttl 600
 *   npm run dev:auth -- token --issuer https://idp.test/ --audience https://mcp.test/mcp
 *
 * --issuer and --audience default to AUTH_ISSUER and MCP_SERVER_URL from .env.
 *
 * `npm run dev:auth` loads `.env`, so `token` uses your MCP_SERVER_URL (audience) and AUTH_ISSUER.
 * Never use these keys or tokens outside local development.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { exportJWK, generateKeyPair, importJWK, type JWK, SignJWT } from 'jose'
import { applyDevKey, type SetupStatus } from './dev-env.ts'

const KEY_FILE = '.dev/signing-key.json'
const DEFAULT_ISSUER = 'http://localhost:8787/dev-issuer'
const DEFAULT_RESOURCE = 'http://localhost:8787/mcp'
const ALL_SCOPES = 'weather:read notes:read notes:write'

const SETUP_MESSAGES: Record<SetupStatus, string> = {
  written: 'local dev key written to AUTH_JWKS',
  unchanged: 'already set up',
  'kept-issuer': 'left as is: AUTH_ISSUER is not the local dev issuer',
  'kept-jwks': 'left as is: AUTH_JWKS holds your own keys',
}

async function ensureKey(): Promise<void> {
  if (!existsSync(KEY_FILE)) {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    const jwk = await exportJWK(privateKey)
    jwk.kid = `dev-${Date.now()}`
    jwk.alg = 'ES256'
    jwk.use = 'sig'
    mkdirSync('.dev', { recursive: true })
    writeFileSync(KEY_FILE, `${JSON.stringify(jwk, null, 2)}\n`, { mode: 0o600 })
  }
}

function devJwks(): string {
  return JSON.stringify({ keys: [publicJwk(loadKey())] })
}

async function init(): Promise<void> {
  await ensureKey()
  console.info('# Add to .env (Node) or .dev.vars (wrangler dev):')
  console.info(`MCP_SERVER_URL=${DEFAULT_RESOURCE}`)
  console.info(`AUTH_ISSUER=${DEFAULT_ISSUER}`)
  console.info(`AUTH_JWKS='${devJwks()}'`)
}

/** `init`, then create `.env` / `.dev.vars` from their examples and fill in the dev key. */
async function setup(): Promise<void> {
  await ensureKey()
  for (const file of ['.env', '.dev.vars']) {
    const created = !existsSync(file)
    const before = readFileSync(created ? `${file}.example` : file, 'utf8')
    const { content, status } = applyDevKey(before, devJwks(), DEFAULT_ISSUER)
    if (created || content !== before) writeFileSync(file, content)
    console.info(`${file}: ${created ? 'created, ' : ''}${SETUP_MESSAGES[status]}`)
  }
  console.info('Next: "npm run dev" (Node) or "npm run dev:worker" (Workers runtime).')
}

function loadKey(): JWK {
  if (!existsSync(KEY_FILE))
    throw new Error(`Run "npm run dev:auth -- init" first (${KEY_FILE} missing)`)
  return JSON.parse(readFileSync(KEY_FILE, 'utf8')) as JWK
}

function publicJwk(jwk: JWK): JWK {
  const { d: _private, ...rest } = jwk
  return rest
}

async function token(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      sub: { type: 'string', default: 'dev-user' },
      scope: { type: 'string', default: ALL_SCOPES },
      ttl: { type: 'string', default: '3600' },
      issuer: { type: 'string', default: process.env.AUTH_ISSUER ?? DEFAULT_ISSUER },
      audience: { type: 'string', default: process.env.MCP_SERVER_URL ?? DEFAULT_RESOURCE },
    },
  })
  const ttl = Number(values.ttl)
  if (!Number.isInteger(ttl) || ttl <= 0) {
    console.error(`--ttl must be a positive whole number of seconds, got "${values.ttl}"`)
    process.exit(1)
  }
  const jwk = loadKey()
  const key = await importJWK(jwk, 'ES256')
  const jwt = await new SignJWT({ scope: values.scope, client_id: 'dev-client' })
    .setProtectedHeader({ alg: 'ES256', kid: jwk.kid ?? 'dev', typ: 'at+jwt' })
    .setIssuer(values.issuer)
    .setAudience(values.audience)
    .setSubject(values.sub)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(key)
  process.stdout.write(`${jwt}\n`)
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'setup') await setup()
else if (command === 'init') await init()
else if (command === 'token') await token(rest)
else {
  console.error(
    'Usage: dev-auth setup | dev-auth init | dev-auth token [--sub id] [--scope "a b"] [--ttl seconds] [--issuer url] [--audience url]',
  )
  process.exit(1)
}
