/**
 * Pure helper of `npm run setup`: put the local dev JWKS into the content of `.env` /
 * `.dev.vars` without overwriting anything the user configured.
 */

export type SetupStatus =
  | 'written'
  | 'unchanged'
  /** AUTH_ISSUER points at a real authorization server: no dev key is added. */
  | 'kept-issuer'
  /** AUTH_JWKS already holds a key that `dev-auth` did not create. */
  | 'kept-jwks'

function readVar(content: string, name: string): string | undefined {
  const raw = content.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]?.trim()
  return raw?.replace(/^(['"])(.*)\1$/, '$2')
}

export function applyDevKey(
  content: string,
  jwks: string,
  devIssuer: string,
): { content: string; status: SetupStatus } {
  const issuer = readVar(content, 'AUTH_ISSUER')
  if (issuer && issuer !== devIssuer) return { content, status: 'kept-issuer' }

  const current = readVar(content, 'AUTH_JWKS')
  if (current === jwks) return { content, status: 'unchanged' }
  // Dev keys have a `dev-<timestamp>` kid, so a key left from an earlier `.dev/` is replaced.
  if (current && !current.includes('"kid":"dev-')) return { content, status: 'kept-jwks' }

  const line = `AUTH_JWKS='${jwks}'`
  if (current !== undefined) {
    return { content: content.replace(/^AUTH_JWKS=.*$/m, () => line), status: 'written' }
  }
  const separator = content === '' || content.endsWith('\n') ? '' : '\n'
  return { content: `${content}${separator}${line}\n`, status: 'written' }
}
