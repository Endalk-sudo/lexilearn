import { describe, it, expect } from 'vitest'
import { createRateLimiter } from '@/server/rate-limit'

describe('rate limiter', () => {
  it('allows requests under the limit', () => {
    const limiter = createRateLimiter(60_000, 3)
    expect(limiter.check('client')).toBe(false)
    expect(limiter.check('client')).toBe(false)
    expect(limiter.check('client')).toBe(false)
  })

  it('blocks the request after the limit is reached', () => {
    const limiter = createRateLimiter(60_000, 3)
    for (let i = 0; i < 3; i++) expect(limiter.check('client')).toBe(false)
    expect(limiter.check('client')).toBe(true)
  })

  it('tracks remaining requests accurately', () => {
    const limiter = createRateLimiter(60_000, 3)
    expect(limiter.remaining('client')).toBe(3)
    limiter.check('client')
    limiter.check('client')
    expect(limiter.remaining('client')).toBe(1)
  })

  it('keeps buckets independent', () => {
    const limiter = createRateLimiter(60_000, 1)
    expect(limiter.check('a')).toBe(false)
    expect(limiter.check('b')).toBe(false)
    expect(limiter.check('a')).toBe(true)
  })

  it('expires hits outside the window', async () => {
    const limiter = createRateLimiter(15, 1)
    expect(limiter.check('client')).toBe(false)
    expect(limiter.check('client')).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(limiter.check('client')).toBe(false)
  })
})
