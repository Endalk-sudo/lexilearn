import { dayKey, daysBetween } from '@/lib/date'

export type DailyChallengeKey = 'sprint' | 'recall' | 'streak'

export type DailyChallenge = {
  key: DailyChallengeKey
  title: string
  description: string
  target: number
  reward: number
  progress: number
  icon: 'target' | 'brain' | 'flame'
}

/**
 * Which of the three challenges is live today.
 *
 * Uses the *local calendar date* via Date.UTC(y, m, d): this yields one integer
 * per local day and increases by exactly one across DST, unlike
 * `Math.floor(Date.now() / 86_400_000)` which rotated at UTC midnight and could
 * disagree with the local-day key used to record claims. Server and client both
 * call this so the claim endpoint cannot pay out a challenge the user was not
 * actually shown.
 */
export function dailyChallengeKey(date = new Date()): DailyChallengeKey {
  const dayNumber = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000)
  const keys: DailyChallengeKey[] = ['sprint', 'recall', 'streak']
  return keys[((dayNumber % keys.length) + keys.length) % keys.length]
}

export const DAILY_CHALLENGE_TITLES: Record<DailyChallengeKey, string> = {
  sprint: '10-word Sprint',
  recall: 'Recall Run',
  streak: 'Show Up',
}

export function getDailyChallenge(
  stats: { learnedToday: number; todayCorrect: number; streak: number; dailyGoal: number; xpToday: number; lastSessionDate?: string },
  date = new Date(),
): DailyChallenge {
  const type = dailyChallengeKey(date)
  if (type === 'sprint') return { key: 'sprint', title: '10-word Sprint', description: 'Review or learn 10 words today.', target: 10, reward: 35, progress: Math.min(10, stats.learnedToday), icon: 'target' }
  if (type === 'recall') return { key: 'recall', title: 'Recall Run', description: 'Get 8 answers right today.', target: 8, reward: 40, progress: Math.min(8, stats.todayCorrect), icon: 'brain' }
  // "Show up" means a session *today*, not merely having a streak from
  // yesterday — otherwise it could be claimed before doing anything.
  const showedUpToday = (stats.lastSessionDate ?? '') === dayKey(date)
  return { key: 'streak', title: 'Show Up', description: 'Keep your daily streak alive.', target: 1, reward: 25, progress: showedUpToday ? 1 : 0, icon: 'flame' }
}

export function formatRelativeDay(date: string | null) {
  if (!date) return 'Never'
  const then = new Date(`${date}T00:00:00`)
  const today = new Date()
  // Calendar-day difference; DST transitions cannot turn "yesterday" into
  // "today" or skip a day.
  const diff = daysBetween(then, today)
  if (diff <= 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return `${diff} days ago`
}
