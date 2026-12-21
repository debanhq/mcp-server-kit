import { describe, expect, it } from 'vitest'
import { effectiveScopes, missingScopes, requireScopes } from '../../src/auth/scopes.ts'

describe('scope hierarchy', () => {
  it('expands implied scopes transitively', () => {
    const implies = { admin: ['write'], write: ['read'] }
    expect([...effectiveScopes(['admin'], implies)].sort()).toEqual(['admin', 'read', 'write'])
  })

  it('notes:write implies notes:read', () => {
    expect(missingScopes({ scopes: ['notes:write'] }, ['notes:read'])).toEqual([])
    expect(missingScopes({ scopes: ['notes:read'] }, ['notes:write'])).toEqual(['notes:write'])
  })

  it('handles cycles', () => {
    expect([...effectiveScopes(['a'], { a: ['b'], b: ['a'] })].sort()).toEqual(['a', 'b'])
  })
})

describe('requireScopes', () => {
  const request = { jsonrpc: '2.0' as const, id: 1, method: 'tools/call' }
  const auth = (scopes: string[]) => ({ token: 't', clientId: 'c', scopes })

  it('challenges with every scope the operation needs', () => {
    const gate = requireScopes('notes:write', 'weather:read')
    expect(gate({ request, authInfo: auth(['weather:read']) })).toMatchObject({
      scopes: ['notes:write', 'weather:read'],
    })
  })

  it('passes when scopes (or implied scopes) are granted', () => {
    expect(
      requireScopes('notes:read')({ request, authInfo: auth(['notes:write']) }),
    ).toBeUndefined()
  })

  it('leaves unauthenticated requests to the bearer gate', () => {
    expect(requireScopes('notes:read')({ request })).toBeUndefined()
  })
})
