import type { JSONWebKeySet } from 'jose'
import { z } from 'zod'

/**
 * Runtime configuration shared by the Cloudflare Workers and Node entry points.
 *
 * Every value comes from environment variables (Workers `vars`/secrets or `process.env`), so
 * the same parser runs on both targets. Parse once at startup and pass the result around;
 * never read `process.env` anywhere else in `src/`.
 */

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean),
  )

const httpUrl = z.url({ protocol: /^https?$/ })

export const envSchema = z.object({
  /**
   * Canonical URI of the MCP endpoint, e.g. `https://mcp.example.com/mcp`.
   * Used as the RFC 8707 resource identifier: access tokens must carry it in `aud`.
   */
  MCP_SERVER_URL: httpUrl,
  /** Issuer (`iss`) of the access tokens, i.e. your authorization server. */
  AUTH_ISSUER: httpUrl,
  /**
   * JWKS endpoint of the authorization server. When unset, `jwks_uri` is discovered from the
   * issuer's RFC 8414 or OpenID Connect discovery metadata, in the order the MCP spec prescribes.
   */
  AUTH_JWKS_URL: httpUrl.optional(),
  /**
   * Inline JWKS JSON (public keys only). Takes precedence over `AUTH_JWKS_URL`; only for local
   * development with `npm run dev:auth -- init` / `npm run dev:auth -- token` and for tests.
   * Refused in production (see `productionReason`).
   */
  AUTH_JWKS: z.string().optional(),
  /** Authorization servers advertised in the protected resource metadata. Defaults to the issuer. */
  AUTH_AUTHORIZATION_SERVERS: csv,
  /** Accepted JWS algorithms. */
  AUTH_ALGORITHMS: csv,
  /** Allowed clock skew when checking `exp`/`nbf`, in seconds. */
  AUTH_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(300).default(30),
  /** Extra hostnames accepted in the `Host` header (the host of `MCP_SERVER_URL` is always allowed). */
  ALLOWED_HOSTS: csv,
  /** Hostnames accepted in the `Origin` header of browser requests. Empty = reject every browser origin. */
  ALLOWED_ORIGINS: csv,
  /**
   * How 2025-era clients (initialize handshake, no per-request `_meta`) are served:
   * `stateless` (default, works everywhere), `sessionful` (Node only, single instance) or `reject`.
   */
  LEGACY_CLIENTS: z.enum(['stateless', 'sessionful', 'reject']).default('stateless'),
  /** Human-readable documentation of this server, advertised as `resource_documentation` (RFC 9728). */
  RESOURCE_DOCUMENTATION_URL: httpUrl.optional(),
  /** `production` applies the production checks even when `MCP_SERVER_URL` is local. */
  NODE_ENV: z.string().optional(),
  /** Base URL of the weather API used by the `get_weather` example tool. */
  WEATHER_API_URL: httpUrl.default('https://api.open-meteo.com'),
  /** Base URL of the geocoding API used by the `get_weather` example tool. */
  GEOCODING_API_URL: httpUrl.default('https://geocoding-api.open-meteo.com'),
})

export type Env = z.input<typeof envSchema>

export interface AppConfig {
  /** Canonical MCP endpoint URL, normalized (no fragment, one trailing slash removed). */
  resourceUrl: URL
  auth: {
    issuer: string
    /** Explicit JWKS endpoint; undefined = discover it from the issuer metadata. */
    jwksUrl?: URL
    jwks?: JSONWebKeySet
    authorizationServers: string[]
    algorithms: string[]
    clockToleranceSeconds: number
  }
  allowedHosts: string[]
  allowedOrigins: string[]
  legacyClients: 'stateless' | 'sessionful' | 'reject'
  documentationUrl?: string
  weatherApiUrl: string
  geocodingApiUrl: string
}

export const DEFAULT_ALGORITHMS = ['RS256', 'PS256', 'ES256', 'EdDSA']

/**
 * Normalize a resource URI the way RFC 8707 clients compare it: lowercase scheme and host
 * (done by `URL`), no default port, no fragment, one trailing slash removed (a bare origin keeps the
 * `/` path that `URL` requires). The path stays case-sensitive.
 */
export function canonicalResourceUrl(value: string): URL {
  const url = new URL(value)
  url.hash = ''
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.slice(0, -1)
  }
  return url
}

/**
 * The resource identifier of a URL returned by `canonicalResourceUrl`, as a string: `https://mcp.example.com/mcp`, or `https://mcp.example.com`
 * (no trailing slash) when the endpoint sits at the root. Used in the protected resource metadata
 * and for audience comparison.
 */
export function resourceIdentifier(url: URL): string {
  // `url` is already canonical (one trailing slash removed): only drop the root `/` here, so a
  // second trailing slash is not silently removed as well.
  const path = url.pathname === '/' ? '' : url.pathname
  return `${url.protocol}//${url.host}${path}${url.search}`
}

function parseJwks(raw: string | undefined): JSONWebKeySet | undefined {
  if (!raw) return undefined
  const parsed: unknown = JSON.parse(raw)
  const jwks = z
    .object({ keys: z.array(z.record(z.string(), z.unknown())).min(1) })
    .parse(parsed) as JSONWebKeySet
  for (const key of jwks.keys) {
    if ('d' in key) throw new Error('AUTH_JWKS must only contain public keys')
  }
  return jwks
}

export class ConfigError extends Error {
  override name = 'ConfigError'
}

export interface LoadConfigOptions {
  /** Target runtime. On `workers`, options that need shared process memory are refused. */
  runtime?: 'node' | 'workers'
  /**
   * Tests only: they serve a public-looking `MCP_SERVER_URL` with a throwaway key or a local stub
   * issuer. Entry points never set it.
   */
  skipProductionChecks?: boolean
}

/**
 * Why this configuration counts as production, or undefined for local development. A public
 * `MCP_SERVER_URL` is enough: `npm start` and Workers do not set `NODE_ENV`.
 */
function productionReason(resourceUrl: URL, nodeEnv: string | undefined): string | undefined {
  if (nodeEnv === 'production') return 'NODE_ENV=production'
  if (!isLoopback(resourceUrl.hostname)) return `MCP_SERVER_URL is ${resourceUrl.href}`
  return undefined
}

export function loadConfig(
  source: Record<string, unknown>,
  options: LoadConfigOptions = {},
): AppConfig {
  const result = envSchema.safeParse(source)
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n')
    throw new ConfigError(`Invalid environment:\n${details}`)
  }
  const env = result.data
  if (env.LEGACY_CLIENTS === 'sessionful' && options.runtime === 'workers') {
    throw new ConfigError(
      'Invalid environment:\n  LEGACY_CLIENTS: LEGACY_CLIENTS=sessionful keeps sessions in memory and is only supported on the Node target; use stateless or reject on Workers',
    )
  }
  const resourceUrl = canonicalResourceUrl(env.MCP_SERVER_URL)
  const issuer = env.AUTH_ISSUER

  const insecure = [resourceUrl, new URL(issuer)].filter(
    (url) => url.protocol !== 'https:' && !isLoopback(url.hostname),
  )
  if (insecure.length > 0) {
    throw new ConfigError(
      `MCP_SERVER_URL and AUTH_ISSUER must use https (http is only allowed for localhost): ${insecure.join(', ')}`,
    )
  }

  const jwks = parseJwks(env.AUTH_JWKS)

  const production = productionReason(resourceUrl, env.NODE_ENV)
  if (production && !options.skipProductionChecks) {
    const problems: string[] = []
    if (isLoopback(new URL(issuer).hostname)) {
      problems.push(
        `AUTH_ISSUER is a local address (${issuer}), which is only for development. Set it to your authorization server.`,
      )
    }
    if (jwks) {
      problems.push(
        'AUTH_JWKS is set. Inline keys (such as the dev key from "npm run setup") replace your authorization server\'s keys: whoever holds the private half can sign a token for any user. Remove AUTH_JWKS from .env and every other place this server reads variables; keys are then loaded from AUTH_ISSUER or AUTH_JWKS_URL.',
      )
    }
    if (problems.length > 0) {
      throw new ConfigError(
        `Refusing to start in production (${production}):\n${problems.map((p) => `  ${p}`).join('\n')}`,
      )
    }
  }

  return {
    resourceUrl,
    auth: {
      issuer,
      ...(env.AUTH_JWKS_URL ? { jwksUrl: new URL(env.AUTH_JWKS_URL) } : {}),
      ...(jwks ? { jwks } : {}),
      authorizationServers:
        env.AUTH_AUTHORIZATION_SERVERS.length > 0 ? env.AUTH_AUTHORIZATION_SERVERS : [issuer],
      algorithms: env.AUTH_ALGORITHMS.length > 0 ? env.AUTH_ALGORITHMS : DEFAULT_ALGORITHMS,
      clockToleranceSeconds: env.AUTH_CLOCK_TOLERANCE_SECONDS,
    },
    // A local MCP_SERVER_URL accepts every loopback name, so http://127.0.0.1:8787/mcp works
    // when the URL says localhost (and vice versa).
    allowedHosts: unique([
      resourceUrl.hostname,
      ...(isLoopback(resourceUrl.hostname) ? LOOPBACK_HOSTS : []),
      ...env.ALLOWED_HOSTS,
    ]),
    allowedOrigins: unique(env.ALLOWED_ORIGINS),
    legacyClients: env.LEGACY_CLIENTS,
    ...(env.RESOURCE_DOCUMENTATION_URL ? { documentationUrl: env.RESOURCE_DOCUMENTATION_URL } : {}),
    weatherApiUrl: env.WEATHER_API_URL,
    geocodingApiUrl: env.GEOCODING_API_URL,
  }
}

/** Settings that are valid but probably not intended. The Node entry prints them at startup. */
export function configWarnings({ resourceUrl, auth }: AppConfig): string[] {
  const local = isLoopback(resourceUrl.hostname) && isLoopback(new URL(auth.issuer).hostname)
  if (!auth.jwks || local) return []
  return [
    'AUTH_JWKS is set, so tokens are verified only against those inline keys: AUTH_JWKS_URL and ' +
      'issuer discovery are ignored. If it holds the local dev key (check .env), remove it.',
  ]
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

export function isLoopback(hostname: string): boolean {
  return LOOPBACK_HOSTS.includes(hostname)
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.toLowerCase()))]
}
