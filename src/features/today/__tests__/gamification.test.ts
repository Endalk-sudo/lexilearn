import { describe, it, expect } from 'vitest'
import { dailyChallengeKey, getDailyChallenge } from '@/features/today/lib/gamification'

describe('dailyChallengeKey', () => {
  it('is stable for every time on the same local day', () => {
    const morning = dailyChallengeKey(new Date('2024-01-15T00:01:00'))
    const evening = dailyChallengeKey(new Date('2024-01-15T23:59:00'))
    expect(morning).toBe(evening)
  })

  it('advances exactly once per calendar day', () => {
    const keys = ['sprint', 'recall', 'streak']
    const day1 = dailyChallengeKey(new Date('2024-01-15T12:00:00'))
    const day2 = dailyChallengeKey(new Date('2024-01-16T12:00:00'))
    expect(keys.indexOf(day2)).toBe((keys.indexOf(day1) + 1) % 3)
  })

  it('is stable across a DST transition', () => {
    // Spring-forward day is only 23 hours long; the key must still advance once.
    const before = dailyChallengeKey(new Date('2024-03-09T12:00:00'))
    const after = dailyChallengeKey(new Date('2024-03-10T12:00:00'))
    const keys = ['sprint', 'recall', 'streak']
    expect(keys.indexOf(after)).toBe((keys.indexOf(before) + 1) % 3)
  })
})

describe('getDailyChallenge', () => {
  const stats = { learnedToday: 10, todayCorrect: 8, streak: 3, dailyGoal: 20, xpToday: 80 }

  it('reports the challenge that matches the day key', () => {
    const challenge = getDailyChallenge(stats, new Date('2024-01-15T12:00:00'))
    expect(challenge.key).toBe(dailyChallengeKey(new Date('2024-01-15T12:00:00')))
  })

  it('clamps sprint progress to its target', () => {
    // Find a sprint day deterministically.
    let date = new Date('2024-01-01T12:00:00')
    while (dailyChallengeKey(date) !== 'sprint') date = new Date(date.getTime() + 86_400_000)
    const challenge = getDailyChallenge({ ...stats, learnedToday: 99 }, date)
    expect(challenge.progress).toBe(challenge.target)
  })
})
