import { describe, expect, it } from 'vitest'
import { signUnsubscribeToken, unsubscribeAddress, verifyUnsubscribeToken } from './stageEmailUnsubscribe'

const secret = 'deployment-secret'

describe('unsubscribe links', () => {
  it('returns the request it was signed for and a digest of the address', () => {
    const token = signUnsubscribeToken(secret, 'farm', 'request-1', 'casey@example.com')
    expect(verifyUnsubscribeToken(secret, token)).toEqual({
      workspaceId: 'farm',
      requestId: 'request-1',
      address: unsubscribeAddress(secret, 'casey@example.com'),
    })
  })

  it('never shows the address it was sent to', () => {
    const token = signUnsubscribeToken(secret, 'farm', 'request-1', 'casey@example.com')
    expect(Buffer.from(token.split('.')[0]!, 'base64url').toString()).not.toContain('casey')
  })

  it('matches the address however it is capitalized', () => {
    expect(unsubscribeAddress(secret, ' Casey@Example.com ')).toBe(unsubscribeAddress(secret, 'casey@example.com'))
  })

  it('tells addresses apart', () => {
    expect(unsubscribeAddress(secret, 'casey@example.com')).not.toBe(unsubscribeAddress(secret, 'robin@example.com'))
  })

  it('refuses a link signed by another deployment', () => {
    expect(verifyUnsubscribeToken(secret, signUnsubscribeToken('other-secret', 'farm', 'request-1', 'casey@example.com'))).toBeUndefined()
  })

  it('refuses a link whose request was changed', () => {
    const [, signature] = signUnsubscribeToken(secret, 'farm', 'request-1', 'casey@example.com').split('.')
    const [payload] = signUnsubscribeToken(secret, 'farm', 'request-2', 'casey@example.com').split('.')
    expect(verifyUnsubscribeToken(secret, `${payload}.${signature}`)).toBeUndefined()
  })

  it('refuses a token signed for another purpose', async () => {
    const { signPublicFormToken } = await import('./publicRequestForm')
    expect(verifyUnsubscribeToken(secret, signPublicFormToken(secret, 'farm'))).toBeUndefined()
  })

  it.each(['', 'one-part', 'a.b.c'])('refuses the malformed token %j', (token) => {
    expect(verifyUnsubscribeToken(secret, token)).toBeUndefined()
  })
})
