import { describe, expect, it } from 'vitest'
import { applyDevKey } from '../../scripts/dev-env.ts'

const ISSUER = 'http://localhost:8787/dev-issuer'
const jwks = '{"keys":[{"kty":"EC","kid":"dev-2"}]}'
const env = (jwksValue: string, issuer = ISSUER) =>
  `# comment\nAUTH_ISSUER=${issuer}\nAUTH_JWKS=${jwksValue}\nPORT=9000\n`

describe('applyDevKey (npm run setup)', () => {
  it('fills the empty AUTH_JWKS line and keeps everything else', () => {
    expect(applyDevKey(env(''), jwks, ISSUER)).toEqual({
      content: env(`'${jwks}'`),
      status: 'written',
    })
  })

  it('appends the line when there is none', () => {
    expect(applyDevKey('PORT=9000', jwks, ISSUER).content).toBe(`PORT=9000\nAUTH_JWKS='${jwks}'\n`)
  })

  it('replaces an older dev key and is idempotent', () => {
    const old = env(`'{"keys":[{"kty":"EC","kid":"dev-1"}]}'`)
    const first = applyDevKey(old, jwks, ISSUER)
    expect(first.content).toBe(env(`'${jwks}'`))
    expect(applyDevKey(first.content, jwks, ISSUER).status).toBe('unchanged')
  })

  it('never touches a real issuer or keys it did not create', () => {
    const real = env('', 'https://idp.example.com/')
    expect(applyDevKey(real, jwks, ISSUER)).toEqual({ content: real, status: 'kept-issuer' })
    const own = env(`'{"keys":[{"kty":"EC","kid":"mine"}]}'`)
    expect(applyDevKey(own, jwks, ISSUER)).toEqual({ content: own, status: 'kept-jwks' })
  })
})
