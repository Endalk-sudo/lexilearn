/**
 * In-memory sliding-window rate limiter for the API.
 *
 * LexiLearn is a single-user local app, so the production limiter uses one
 * fixed key — never a client-controlled header such as X-Forwarded-For, which
 * can be changed on every request to bypass the limit. The factory is exported
 * so tests can create isolated instances instead of sharing mutable state.
 * For a multi-instance deployment this should be replaced with Redis.
 */

export type RateLimiter = {
  check: (key: string) => boolean
  remaining: (key: string) => number
}

export function createRateLimiter(windowMs = 60_000, maxRequests = 300): RateLimiter {
  const buckets = new Map<string, number[]>()

  function prune(key: string, now: number): number[] {
    const hits = buckets.get(key) ?? []
    const live = hits.filter((t) => t > now - windowMs)
    if (live.length) buckets.set(key, live)
    else buckets.delete(key)
    return live
  }

  return {
    check(key) {
      const now = Date.now()
      const hits = prune(key, now)
      if (hits.length >= maxRequests) return true
      hits.push(now)
      buckets.set(key, hits)
      return false
    },
    remaining(key) {
      return Math.max(0, maxRequests - prune(key, Date.now()).length)
    },
  }
}

export const rateLimiter = createRateLimiter()

/** Backwards-compatible wrapper used by the API route. */
export function isRateLimited(key: string): boolean {
  return rateLimiter.check(key)
}

export function getRateLimitRemaining(key: string): number {
  return rateLimiter.remaining(key)
}
