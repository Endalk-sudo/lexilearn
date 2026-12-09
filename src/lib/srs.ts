// SM-2 Spaced Repetition Algorithm
// Adapted from SuperMemo 2 — ported to TypeScript for LexiLearn

export type SrsCard = {
  easeFactor: number
  interval: number
  repetitions: number
  lastReviewed: Date | null
  totalReviews: number
  correctReviews: number
  status: string // new | learning | reviewing | mastered
  nextReview: Date
}

export type Grade = 0 | 3 | 4 | 5 // 0=Again, 3=Hard, 4=Good, 5=Easy

/**
 * Safety rails the pure SM-2 formula lacks. Without a ceiling, Easy grades
 * raise EF ~0.1 each time and multiply the interval super-exponentially; by
 * roughly the 16th consecutive Easy the interval overflows Date and the
 * NOT NULL nextReview upsert throws, permanently stranding the card.
 */
export const MAX_INTERVAL_DAYS = 36_500 // 100 years
export const MAX_EASE_FACTOR = 3.0
export const MIN_EASE_FACTOR = 1.3

export const GRADE_LABELS: Record<Grade, string> = {
  0: 'Again',
  3: 'Hard',
  4: 'Good',
  5: 'Easy',
}

export const GRADE_XP: Record<Grade, number> = {
  0: 1,  // Again — small XP for trying
  3: 3,  // Hard
  4: 5,  // Good
  5: 8,  // Easy
}

export function calculateSm2(card: SrsCard, quality: Grade): SrsCard {
  const updatedCard: SrsCard = { ...card, lastReviewed: new Date() }

  if (quality < 3) {
    // Forgot the word — reset
    updatedCard.repetitions = 0
    updatedCard.interval = 1
    updatedCard.status = 'learning'
  } else {
    // Remembered — advance
    if (updatedCard.repetitions === 0) {
      updatedCard.interval = 1
    } else if (updatedCard.repetitions === 1) {
      updatedCard.interval = 6
    } else {
      updatedCard.interval = Math.min(
        MAX_INTERVAL_DAYS,
        Math.max(1, Math.round(updatedCard.interval * updatedCard.easeFactor))
      )
    }
    updatedCard.repetitions += 1

    if (updatedCard.repetitions >= 5 && updatedCard.interval >= 21) {
      updatedCard.status = 'mastered'
    } else if (updatedCard.repetitions >= 2) {
      // Second and later successes leave the learning stage.
      updatedCard.status = 'reviewing'
    } else {
      // First success: still learning — one correct recall is not enough to
      // call the word "reviewing" (F-103).
      updatedCard.status = 'learning'
    }
  }

  // Update Ease Factor (SM-2 formula)
  const q = quality
  const efDelta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)
  updatedCard.easeFactor = Math.min(
    MAX_EASE_FACTOR,
    Math.max(MIN_EASE_FACTOR, updatedCard.easeFactor + efDelta)
  )

  // Update Stats
  updatedCard.totalReviews += 1
  if (quality >= 3) {
    updatedCard.correctReviews += 1
  }

  // Schedule next review. Guard the Date anyway: a legacy row may already hold
  // an interval from before the cap was introduced.
  const next = new Date()
  next.setDate(next.getDate() + updatedCard.interval)
  updatedCard.nextReview = Number.isFinite(next.getTime()) ? next : new Date(Date.now() + 86_400_000)

  return updatedCard
}

// Levels & XP curve (used by gamification)
export const LEVELS = [
  { name: 'Beginner', minXp: 0 },
  { name: 'Novice', minXp: 100 },
  { name: 'Intermediate', minXp: 300 },
  { name: 'Advanced', minXp: 700 },
  { name: 'Expert', minXp: 1500 },
  { name: 'Master', minXp: 3000 },
] as const

export function getLevel(xp: number) {
  let level: typeof LEVELS[number] = LEVELS[0]
  let nextLevel: typeof LEVELS[number] | null = null
  for (let i = 0; i < LEVELS.length; i++) {
    if (xp >= LEVELS[i].minXp) {
      level = LEVELS[i]
      nextLevel = LEVELS[i + 1] ?? null
    }
  }
  const progressIntoLevel = xp - level.minXp
  const span = nextLevel ? nextLevel.minXp - level.minXp : 0
  const pct = nextLevel ? Math.min(100, Math.round((progressIntoLevel / span) * 100)) : 100
  return { level, nextLevel, progressIntoLevel, span, pct, xp }
}
