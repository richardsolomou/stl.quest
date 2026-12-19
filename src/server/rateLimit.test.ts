import { describe, expect, it } from 'vitest'
import { failureWindowLimiter, fixedWindowLimiter } from './rateLimit'

describe('fixedWindowLimiter', () => {
  it('allows up to the limit in one window', () => {
    const take = fixedWindowLimiter(2, 60_000, () => 0)
    take('key')

    expect(take('key')).toEqual({ allowed: true })
  })

  it('refuses past the limit until the window ends', () => {
    const take = fixedWindowLimiter(1, 60_000, () => 15_000)
    take('key')

    expect(take('key')).toEqual({ allowed: false, retryAfterSeconds: 45 })
  })

  it('counts each key on its own', () => {
    const take = fixedWindowLimiter(1, 60_000, () => 0)
    take('one')

    expect(take('two').allowed).toBe(true)
  })

  it('starts counting again in the next window', () => {
    let now = 0
    const take = fixedWindowLimiter(1, 60_000, () => now)
    take('key')
    now = 60_000

    expect(take('key').allowed).toBe(true)
  })
})

describe('failureWindowLimiter', () => {
  it('never blocks a key that only succeeds', () => {
    const limiter = failureWindowLimiter(1, 60_000, () => 0)

    expect([limiter.blocked('key'), limiter.blocked('key'), limiter.blocked('key')]).toEqual([undefined, undefined, undefined])
  })

  it('blocks a key once it fails the limit, until the window ends', () => {
    const limiter = failureWindowLimiter(2, 60_000, () => 15_000)
    limiter.fail('key')
    const afterOne = limiter.blocked('key')
    limiter.fail('key')

    expect({ afterOne, afterTwo: limiter.blocked('key'), other: limiter.blocked('other') }).toEqual({
      afterOne: undefined,
      afterTwo: { retryAfterSeconds: 45 },
      other: undefined,
    })
  })

  it('forgets failures in the next window', () => {
    let now = 0
    const limiter = failureWindowLimiter(1, 60_000, () => now)
    limiter.fail('key')
    now = 60_000

    expect(limiter.blocked('key')).toBeUndefined()
  })
})
