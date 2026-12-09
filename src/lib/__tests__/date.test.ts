import { describe, it, expect } from 'vitest'
import { dayKey, startOfDay, addDays, daysBetween } from '@/lib/date'

describe('dayKey', () => {
  it('formats a date as YYYY-MM-DD', () => {
    expect(dayKey(new Date('2024-01-15T10:30:00'))).toBe('2024-01-15')
  })

  it('handles midnight correctly', () => {
    expect(dayKey(new Date('2024-01-15T00:00:00'))).toBe('2024-01-15')
  })

  it('handles end of day correctly', () => {
    expect(dayKey(new Date('2024-01-15T23:59:59'))).toBe('2024-01-15')
  })
})

describe('startOfDay', () => {
  it('returns midnight of the same day', () => {
    const result = startOfDay(new Date('2024-01-15T10:30:00'))
    expect(result.getHours()).toBe(0)
    expect(result.getMinutes()).toBe(0)
    expect(result.getSeconds()).toBe(0)
    expect(result.getMilliseconds()).toBe(0)
  })
})

describe('addDays', () => {
  it('adds days correctly', () => {
    const result = addDays(new Date('2024-01-15'), 5)
    expect(dayKey(result)).toBe('2024-01-20')
  })

  it('subtracts days with negative value', () => {
    const result = addDays(new Date('2024-01-15'), -5)
    expect(dayKey(result)).toBe('2024-01-10')
  })

  it('handles month boundaries', () => {
    const result = addDays(new Date('2024-01-31'), 1)
    expect(dayKey(result)).toBe('2024-02-01')
  })

  it('handles year boundaries', () => {
    const result = addDays(new Date('2024-12-31'), 1)
    expect(dayKey(result)).toBe('2025-01-01')
  })
})

describe('daysBetween', () => {
  it('counts calendar days, not milliseconds', () => {
    expect(daysBetween(new Date('2024-01-15T23:30:00'), new Date('2024-01-16T00:30:00'))).toBe(1)
    expect(daysBetween(new Date('2024-01-15'), new Date('2024-01-15'))).toBe(0)
    expect(daysBetween(new Date('2024-01-16'), new Date('2024-01-15'))).toBe(-1)
  })

  it('is stable across a DST transition', () => {
    // US spring-forward: local midnights are 23 hours apart.
    expect(daysBetween(new Date('2024-03-09T00:00:00'), new Date('2024-03-10T00:00:00'))).toBe(1)
    // US fall-back: local midnights are 25 hours apart.
    expect(daysBetween(new Date('2024-11-02T00:00:00'), new Date('2024-11-03T00:00:00'))).toBe(1)
  })
})
