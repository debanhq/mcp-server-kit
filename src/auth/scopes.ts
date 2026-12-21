import type { AuthInfo, ScopeChallengeHandler } from '@modelcontextprotocol/server'

/**
 * OAuth scopes understood by this server. Add a scope when you add a tool that needs a separate
 * grant, and configure it in your authorization server.
 */
export const SCOPES = {
  weatherRead: 'weather:read',
  notesRead: 'notes:read',
  notesWrite: 'notes:write',
} as const

export type Scope = (typeof SCOPES)[keyof typeof SCOPES]

/** Every scope a tool may require. */
export const SUPPORTED_SCOPES: readonly Scope[] = [
  SCOPES.weatherRead,
  SCOPES.notesRead,
  SCOPES.notesWrite,
]

/**
 * The minimal scopes for basic use, requested on first authorization: advertised as
 * `scopes_supported` in the protected resource metadata and in the `scope` parameter of 401
 * challenges (MCP authorization, scope minimization). Anything else, here `notes:write`, is
 * obtained by step-up: the tool answers `403 insufficient_scope` naming the extra scope and the
 * client re-authorizes for it.
 */
export const BASIC_SCOPES: readonly Scope[] = [SCOPES.weatherRead, SCOPES.notesRead]

/**
 * Scope hierarchy: a granted scope implies the scopes listed for it. The MCP authorization spec
 * requires servers to honour such relations (for example "write implies read").
 */
export const SCOPE_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  [SCOPES.notesWrite]: [SCOPES.notesRead],
}

/** Expand the scopes granted on a token with everything they imply (transitively). */
export function effectiveScopes(
  granted: readonly string[],
  implies: Readonly<Record<string, readonly string[]>> = SCOPE_IMPLIES,
): Set<string> {
  const result = new Set<string>()
  const queue = [...granted]
  for (let scope = queue.shift(); scope !== undefined; scope = queue.shift()) {
    if (result.has(scope)) continue
    result.add(scope)
    queue.push(...(implies[scope] ?? []))
  }
  return result
}

export function missingScopes(
  authInfo: Pick<AuthInfo, 'scopes'>,
  required: readonly string[],
  implies?: Readonly<Record<string, readonly string[]>>,
): string[] {
  const granted = effectiveScopes(authInfo.scopes, implies)
  return required.filter((scope) => !granted.has(scope))
}

/**
 * Per-tool scope gate. When any required scope is missing, the SDK answers
 * `403 insufficient_scope` and the challenge lists **all** scopes the operation needs, so the
 * client can step up in a single authorization round trip.
 *
 * Unauthenticated requests are left to the bearer-auth gate in front of the MCP handler.
 */
export function requireScopes(...required: readonly [string, ...string[]]): ScopeChallengeHandler {
  return ({ authInfo }) => {
    if (!authInfo) return undefined
    if (missingScopes(authInfo, required).length === 0) return undefined
    return {
      scopes: required,
      errorDescription: `This operation requires: ${required.join(' ')}`,
    }
  }
}
