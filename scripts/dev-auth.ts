/**
 * Local development authorization: a throwaway signing key plus a token minter, so you can call
 * the server (curl, MCP Inspector, tests) without setting up an identity provider.
 *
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

const KEY_FILE = '.dev/signing-key.json'
const DEFAULT_ISSUER = 'http://localhost:8787/dev-issuer'
const DEFAULT_RESOURCE = 'http://localhost:8787/mcp'
const ALL_SCOPES = 'weather:read notes:read notes:write'

async function init(): Promise<void> {
  if (!existsSync(KEY_FILE)) {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    const jwk = await exportJWK(privateKey)
    jwk.kid = `dev-${Date.now()}`
    jwk.alg = 'ES256'
    jwk.use = 'sig'
    mkdirSync('.dev', { recursive: true })
    writeFileSync(KEY_FILE, `${JSON.stringify(jwk, null, 2)}\n`, { mode: 0o600 })
  }
  const jwks = { keys: [publicJwk(loadKey())] }
  console.info('# Add to .env (Node) or .dev.vars (wrangler dev):')
  console.info(`MCP_SERVER_URL=${DEFAULT_RESOURCE}`)
  console.info(`AUTH_ISSUER=${DEFAULT_ISSUER}`)
  console.info(`AUTH_JWKS='${JSON.stringify(jwks)}'`)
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
if (command === 'init') await init()
else if (command === 'token') await token(rest)
else {
  console.error(
    'Usage: dev-auth init | dev-auth token [--sub id] [--scope "a b"] [--ttl seconds] [--issuer url] [--audience url]',
  )
  process.exit(1)
}
