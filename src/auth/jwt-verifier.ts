import {
  type AuthInfo,
  OAuthError,
  OAuthErrorCode,
  type OAuthTokenVerifier,
} from '@modelcontextprotocol/server'
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
} from 'jose'
import { canonicalResourceUrl, resourceIdentifier } from '../config.ts'

export interface JwtVerifierOptions {
  /** Expected `iss` claim. */
  issuer: string
  /**
   * Canonical URI of this MCP server (RFC 8707 resource indicator). The token's `aud` claim
   * must contain it (compared after normalization, see `audienceMatches`) — tokens minted for any other resource are refused (no token passthrough).
   */
  resource: URL
  /**
   * Remote JWKS endpoint of the authorization server. When neither this nor `jwks` is set, the
   * endpoint is discovered from the issuer's metadata (see `metadataUrls`, `discoverJwksUri`).
   */
  jwksUrl?: URL
  /** Inline public JWKS (local development and tests). Takes precedence over `jwksUrl`. */
  jwks?: JSONWebKeySet
  /** Accepted JWS algorithms; `none` and HMAC algorithms are never accepted. */
  algorithms: string[]
  clockToleranceSeconds?: number
}

/**
 * Local JWT access-token verification for the MCP resource server (OAuth 2.1 §5.2).
 *
 * Checks, in order: signature against the authorization server's JWKS, `iss`, `aud` (must
 * contain this server's canonical URI), `exp`/`nbf`, and presence of `sub`. The audience check
 * here is the one that matters: the resulting {@link AuthInfo} reports the configured
 * `resource`, so the SDK's `expectedResource` comparison in the HTTP layer compares the
 * configuration with itself and always passes. It is kept only because the SDK requires
 * `AuthInfo.resource` when `expectedResource` is set; do not rely on it as a second check.
 */
export function createJwtVerifier(options: JwtVerifierOptions): OAuthTokenVerifier {
  const algorithms = options.algorithms.filter((alg) => alg !== 'none' && !alg.startsWith('HS'))
  if (algorithms.length === 0) throw new Error('No asymmetric JWS algorithm configured')

  let keys: JWTVerifyGetKey
  if (options.jwks) {
    keys = createLocalJWKSet(options.jwks)
  } else if (options.jwksUrl) {
    keys = keySetUnavailableOnFailure(createRemoteJWKSet(options.jwksUrl, REMOTE_JWKS_OPTIONS))
  } else {
    keys = keySetUnavailableOnFailure(discoveredKeySet(options.issuer))
  }
  const resource = resourceIdentifier(options.resource)

  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      let payload: JWTPayload
      try {
        ;({ payload } = await jwtVerify(token, keys, {
          issuer: options.issuer,
          algorithms,
          clockTolerance: options.clockToleranceSeconds ?? 30,
          requiredClaims: ['exp', 'sub', 'aud'],
        }))
      } catch (error) {
        throw toOAuthError(error)
      }
      if (!audienceMatches(payload.aud, resource)) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid token claim: aud')
      }

      return {
        token,
        clientId: clientIdOf(payload),
        scopes: scopesOf(payload),
        // `exp` is a required claim above, so it is always a number here.
        expiresAt: payload.exp as number,
        resource: options.resource,
        extra: { sub: payload.sub, iss: payload.iss },
      }
    },
  }
}

/**
 * Whether the token's `aud` (string or array) names this resource. Each value is compared after
 * the same normalization as `MCP_SERVER_URL` (scheme/host case, default port, fragment, one
 * trailing slash), so `https://MCP.example.com/mcp/` matches `https://mcp.example.com/mcp`.
 * Values that are not absolute URLs never match.
 */
export function audienceMatches(aud: unknown, resource: string): boolean {
  const values = Array.isArray(aud) ? aud : [aud]
  return values.some((value) => {
    if (typeof value !== 'string') return false
    try {
      return resourceIdentifier(canonicalResourceUrl(value)) === resource
    } catch {
      return false
    }
  })
}

/**
 * Thrown when the authorization server's key set cannot be fetched (network error, timeout,
 * non-200 answer, invalid JSON). This is an outage on the server side, not a bad token, so it
 * maps to `temporarily_unavailable` (HTTP 503) instead of `invalid_token` (HTTP 401): a 401
 * would make clients throw away a valid token and restart authorization.
 */
export class KeySetUnavailableError extends OAuthError {
  constructor(cause: unknown) {
    super(OAuthErrorCode.TemporarilyUnavailable, 'Authorization server keys are unavailable')
    this.cause = cause
  }
}

const REMOTE_JWKS_OPTIONS = { timeoutDuration: 5000, cooldownDuration: 30_000 }
const DISCOVERY_TIMEOUT_MS = 5000

/**
 * Well-known metadata URLs for an issuer, in the order the MCP authorization spec tells clients
 * to try them (authorization server discovery):
 * - issuer without a path: RFC 8414 `/.well-known/oauth-authorization-server`, then OpenID
 *   Connect `/.well-known/openid-configuration`;
 * - issuer with a path: RFC 8414 with the path inserted, OpenID Connect with the path inserted,
 *   then OpenID Connect with the path appended.
 */
export function metadataUrls(issuer: string): URL[] {
  const url = new URL(issuer)
  const path = url.pathname.replace(/\/$/, '')
  if (path === '') {
    return [
      new URL(`${url.origin}/.well-known/oauth-authorization-server`),
      new URL(`${url.origin}/.well-known/openid-configuration`),
    ]
  }
  return [
    new URL(`${url.origin}/.well-known/oauth-authorization-server${path}`),
    new URL(`${url.origin}/.well-known/openid-configuration${path}`),
    new URL(`${url.origin}${path}/.well-known/openid-configuration`),
  ]
}

/** Fetch the issuer metadata and return its `jwks_uri`. The metadata `issuer` must match. */
export async function discoverJwksUri(
  issuer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<URL> {
  const problems: string[] = []
  for (const url of metadataUrls(issuer)) {
    try {
      const response = await fetchImpl(url, {
        headers: { accept: 'application/json' },
        // Redirects are not followed: a 3xx is not `ok`. Workers reject `redirect: 'error'`.
        redirect: 'manual',
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      })
      if (!response.ok) {
        await response.body?.cancel()
        problems.push(`${url}: HTTP ${response.status}`)
        continue
      }
      const metadata = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown }
      if (metadata.issuer !== issuer) {
        // RFC 8414 §3.3 / OIDC Discovery §4.3: never use metadata issued for another issuer.
        problems.push(`${url}: issuer ${String(metadata.issuer)} does not match ${issuer}`)
        continue
      }
      if (typeof metadata.jwks_uri !== 'string') {
        problems.push(`${url}: no jwks_uri`)
        continue
      }
      return new URL(metadata.jwks_uri)
    } catch (error) {
      problems.push(`${url}: ${(error as Error).message}`)
    }
  }
  throw new Error(`Cannot discover jwks_uri for ${issuer} (${problems.join('; ')})`)
}

/**
 * Key set resolved lazily on first use (Workers forbid I/O at startup). A failed discovery is
 * retried on a later request, at most every 30 seconds.
 */
function discoveredKeySet(issuer: string): JWTVerifyGetKey {
  let keySet: Promise<JWTVerifyGetKey> | undefined
  let failedAt = 0
  let lastError: unknown
  return async (header, token) => {
    if (!keySet) {
      if (Date.now() - failedAt < 30_000) throw new KeySetUnavailableError(lastError)
      keySet = discoverJwksUri(issuer).then(
        (uri) => createRemoteJWKSet(uri, REMOTE_JWKS_OPTIONS),
        (error: unknown) => {
          keySet = undefined
          failedAt = Date.now()
          lastError = error
          throw error
        },
      )
    }
    return (await keySet)(header, token)
  }
}

function keySetUnavailableOnFailure(getKey: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (header, token) => {
    try {
      return await getKey(header, token)
    } catch (error) {
      if (error instanceof KeySetUnavailableError) throw error
      // No (or several) keys matching the token's `kid`: the key set loaded fine, the token is bad.
      if (
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWKSMultipleMatchingKeys
      ) {
        throw error
      }
      throw new KeySetUnavailableError(error)
    }
  }
}

function toOAuthError(error: unknown): OAuthError {
  if (error instanceof OAuthError) return error
  if (error instanceof errors.JWTExpired) {
    return new OAuthError(OAuthErrorCode.InvalidToken, 'Token has expired')
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    return new OAuthError(OAuthErrorCode.InvalidToken, `Invalid token claim: ${error.claim}`)
  }
  return new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid access token')
}

/**
 * Granted scopes: the union of `scope` (RFC 9068, space separated), `scp` (array or space
 * separated string) and `permissions` (array, e.g. Auth0 RBAC). All present claims are merged,
 * because providers often send several at once (Auth0 with RBAC puts OIDC scopes in `scope` and
 * API permissions in `permissions`).
 */
export function scopesOf(payload: JWTPayload): string[] {
  const scopes = new Set<string>()
  for (const claim of [payload.scope, payload.scp, payload.permissions]) {
    const list = typeof claim === 'string' ? claim.split(' ') : Array.isArray(claim) ? claim : []
    for (const scope of list) {
      if (typeof scope === 'string' && scope !== '') scopes.add(scope)
    }
  }
  return [...scopes]
}

function clientIdOf(payload: JWTPayload): string {
  for (const claim of ['client_id', 'azp', 'cid'] as const) {
    const value = payload[claim]
    if (typeof value === 'string' && value !== '') return value
  }
  return 'unknown'
}

/** The verified subject (`sub`) of a token, used as the user id for data ownership. */
export function subjectOf(authInfo: AuthInfo | undefined): string | undefined {
  const sub = authInfo?.extra?.sub
  return typeof sub === 'string' && sub !== '' ? sub : undefined
}
