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

export interface JwtVerifierOptions {
  /** Expected `iss` claim. */
  issuer: string
  /**
   * Canonical URI of this MCP server (RFC 8707 resource indicator). The token's `aud` claim
   * must contain it — tokens minted for any other resource are refused (no token passthrough).
   */
  resource: URL
  /** Remote JWKS endpoint of the authorization server. */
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
 * contain this server's canonical URI), `exp`/`nbf`, and presence of `sub`. The resulting
 * {@link AuthInfo} carries the RFC 8707 `resource` so the SDK's `expectedResource` comparison
 * applies a second, independent audience check.
 */
export function createJwtVerifier(options: JwtVerifierOptions): OAuthTokenVerifier {
  const algorithms = options.algorithms.filter((alg) => alg !== 'none' && !alg.startsWith('HS'))
  if (algorithms.length === 0) throw new Error('No asymmetric JWS algorithm configured')

  let keys: JWTVerifyGetKey
  if (options.jwks) {
    keys = createLocalJWKSet(options.jwks)
  } else if (options.jwksUrl) {
    keys = createRemoteJWKSet(options.jwksUrl, { timeoutDuration: 5000, cooldownDuration: 30_000 })
  } else {
    throw new Error('Either jwks or jwksUrl is required')
  }
  const audience = options.resource.href

  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      let payload: JWTPayload
      try {
        ;({ payload } = await jwtVerify(token, keys, {
          issuer: options.issuer,
          audience,
          algorithms,
          clockTolerance: options.clockToleranceSeconds ?? 30,
          requiredClaims: ['exp', 'sub'],
        }))
      } catch (error) {
        throw toOAuthError(error)
      }

      return {
        token,
        clientId: clientIdOf(payload),
        scopes: scopesOf(payload),
        // `exp` is a required claim above, so it is always a number here.
        expiresAt: payload.exp as number,
        resource: new URL(audience),
        extra: { sub: payload.sub, iss: payload.iss },
      }
    },
  }
}

function toOAuthError(error: unknown): OAuthError {
  if (error instanceof errors.JWKSTimeout || error instanceof errors.JOSENotSupported) {
    return new OAuthError(OAuthErrorCode.ServerError, 'Unable to verify access token')
  }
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
