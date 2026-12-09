// LexiLearn seed script — populates the "English Vocabulary CEFR A1–B2" deck
// hierarchy from the curated per-level CSVs in docs/.
// Run with: pnpm db:seed  (pass --force to replace an existing campaign)
//
// Safety properties:
//  - Every CSV is read, parsed and validated BEFORE anything is deleted.
//  - The wipe and all inserts run in ONE SQLite transaction, so a failure
//    leaves the previous database untouched.
//  - Settings / stored AI keys are preserved; only learning progress resets.

import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { resolveDbPath } from '../src/db/env'
import { createId } from '../src/db/id'
import { parseCsv } from '../src/features/library/lib/csv-parser'

const sqlite = new Database(resolveDbPath())
sqlite.pragma('foreign_keys = ON')

const ROOT_DECK_ID = 'english-cefr-vocabulary'
const ROOT_DECK_NAME = 'English Vocabulary (CEFR A1–B2)'

/** CEFR levels, easiest first — the order sub-decks are created in. */
const LEVELS = ['A1', 'A2', 'B1', 'B2'] as const
type Level = (typeof LEVELS)[number]

/** Per-level deck copy. B1/B2 are the exam-prep stretch; A1/A2 the foundation. */
const LEVEL_BLURB: Record<Level, string> = {
  A1: 'Foundation: the most frequent everyday words, phrasal basics and core function words.',
  A2: 'Elementary: everyday topics, routines, descriptions and common workplace language.',
  B1: 'Intermediate: familiar work, travel and study topics with everyday idiom.',
  B2: 'Upper-intermediate: nuanced argument, academic register and exam-prep lexis.',
}

const csvPath = (level: Level) =>
  path.resolve(process.cwd(), `docs/${level}_Vocabulary.csv`)

const FORCE = process.argv.includes('--force') || process.env.LEXILEARN_SEED_FORCE === '1'

/** Split the CSV `categories` column (`actions | daily life`). */
function splitCategories(raw?: string): string[] {
  if (!raw?.trim()) return []
  return [...new Set(raw.split(/[|,]/).map((s) => s.trim()).filter(Boolean))]
}

function loadAndValidate() {
  const wordsByLevel = LEVELS.map((level) => {
    const p = csvPath(level)
    if (!fs.existsSync(p)) throw new Error(`Missing CSV: ${p}`)
    const words = parseCsv(fs.readFileSync(p, 'utf8'))
    // Guard against a silent column-shift: a shifted parse still "succeeds",
    // it just fills the wrong fields (see csv-parser's header detection).
    const bad = words.filter((w) => !w.word?.trim() || !w.definition || !w.example || !w.cefr)
    if (bad.length) {
      throw new Error(
        `${level}: ${bad.length} row(s) missing word/definition/example/cefr — ` +
          `bad header mapping? e.g. "${bad[0]?.word ?? ''}". ` +
          `Got keys: ${JSON.stringify(Object.keys(words[0] ?? {}))}`,
      )
    }
    const offLevel = words.filter((w) => w.cefr!.trim().toUpperCase() !== level)
    if (offLevel.length) {
      console.warn(`  ⚠️  ${level}: ${offLevel.length} row(s) tagged with another level; keeping their CSV tag.`)
    }
    return { level, words }
  })
  for (const { level, words } of wordsByLevel) {
    console.log(`  📄 Validated CEFR ${level}: ${words.length} words`)
  }
  return wordsByLevel
}

async function main() {
  console.log(`🌱 Seeding LexiLearn database with ${ROOT_DECK_NAME}...`)

  // Seeding replaces the vocabulary deck, so it must never silently wipe a
  // learner's history. An existing database requires an explicit --force.
  const existing = sqlite.prepare('select id from Deck limit 1').get() as { id: string } | undefined
  if (existing && !FORCE) {
    console.log('\n⚠️  This database already contains decks and study progress.')
    console.log('    Seeding would delete review history, SRS cards and mentor data.')
    console.log('    Re-run with:  pnpm db:seed -- --force')
    console.log('    (or set LEXILEARN_SEED_FORCE=1)\n')
    return
  }

  // Read + validate everything before the first destructive statement.
  const wordsByLevel = loadAndValidate()
  const totalWords = wordsByLevel.reduce((n, w) => n + w.words.length, 0)
  const subDecks = wordsByLevel.map(({ level, words }) => ({
    id: `english-cefr-${level.toLowerCase()}`,
    name: `CEFR ${level} (${words.length.toLocaleString('en-US')} words)`,
    description: `${LEVEL_BLURB[level]} ${words.length.toLocaleString('en-US')} words, ranked easiest to hardest.`,
    words,
  }))

  const progressKeys = [
    'streak', 'longestStreak', 'lastSessionDate', 'totalXp',
    'totalReviews', 'totalCorrect', 'achievements',
    'streakShieldUsedDate', 'challengeClaimedDate', 'xpDayKey', 'xpToday',
  ]

  const initialStats: Record<string, string> = {
    streak: '0',
    longestStreak: '0',
    lastSessionDate: '',
    totalXp: '0',
    dailyGoal: '20',
    ttsVoice: '',
    ttsRate: '1',
    theme: 'system',
    totalReviews: '0',
    totalCorrect: '0',
    achievements: '[]',
    streakShieldUsedDate: '',
    challengeClaimedDate: '',
    xpDayKey: '',
    xpToday: '0',
  }

  const deleteTables = [
    'ReviewLog', 'QuizSession', 'SrsCard',
    'MentorFeedback', 'MentorAttempt', 'MentorNode', 'MentorBranch',
    'MentorTurn', 'MentorProject', 'MentorErrorCard', 'MentorSkillMastery',
    'MentorWeeklyReport', 'PronunciationAttempt', 'NaturalnessAttempt',
    'MentorKnowledge', 'MentorSession', 'PracticeMaterial', 'ErrorLog',
    'MentorProfile', 'WordCategory', 'Word', 'Category', 'Deck',
  ]

  const insertDeck = sqlite.prepare(
    'INSERT INTO Deck (id, name, description, isCustom, parentId, createdAt) VALUES (?, ?, ?, ?, ?, ?)'
  )
  const insertWord = sqlite.prepare(
    `INSERT INTO Word (id, word, pos, ipa, syllables, cefr, definitions, examples, synonyms, antonyms, etymology, amharic, category, deckId, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const insertCategory = sqlite.prepare(
    'INSERT INTO Category (id, name, color, createdAt) VALUES (?, ?, ?, ?)'
  )
  const insertWordCategory = sqlite.prepare(
    'INSERT OR IGNORE INTO WordCategory (wordId, categoryId) VALUES (?, ?)'
  )
  const insertStat = sqlite.prepare(
    'INSERT INTO AppStat (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING'
  )
  const deleteStat = sqlite.prepare('DELETE FROM AppStat WHERE key = ?')

  const splitList = (s?: string) => {
    if (!s?.trim()) return null
    const values = s.split(/[|,]/).map((x) => x.trim()).filter(Boolean)
    return values.length ? JSON.stringify(values) : null
  }
  const text = (s?: string | null) => {
    const v = s?.trim()
    return v ? v : null
  }

  const now = Date.now()
  const categoryIds = new Map<string, string>()
  let linkedCategories = 0

  const seed = sqlite.transaction(() => {
    for (const table of deleteTables) sqlite.prepare(`DELETE FROM ${table}`).run()
    for (const key of progressKeys) deleteStat.run(key)

    insertDeck.run(
      ROOT_DECK_ID,
      ROOT_DECK_NAME,
      `Curated English vocabulary graded A1→B2 (${totalWords.toLocaleString('en-US')} words) with part of speech, definition, example, IPA, synonyms, antonyms, Amharic translation and categories. Ships with the app.`,
      0,
      null,
      now,
    )

    for (const sd of subDecks) {
      insertDeck.run(sd.id, sd.name, sd.description, 0, ROOT_DECK_ID, now)
    }

    let index = 0
    for (const sd of subDecks) {
      const seen = new Set<string>()
      for (const w of sd.words) {
        const key = w.word.trim().toLowerCase()
        if (!key || seen.has(key)) continue
        seen.add(key)

        const wordId = createId()
        const pos = text(w.pos)
        const definition = text(w.definition)
        const cats = splitCategories(w.categories)
        insertWord.run(
          wordId,
          w.word.trim(),
          pos,
          text(w.ipa),
          null,
          w.cefr?.trim().toUpperCase() ?? null,
          definition ? JSON.stringify([{ pos: pos ?? 'n.', text: definition }]) : null,
          w.example?.trim() ? JSON.stringify([w.example.trim()]) : null,
          splitList(w.synonyms),
          splitList(w.antonyms),
          null,
          text(w.amharic),
          cats[0] ?? null,
          sd.id,
          now + index++,
        )

        for (const name of cats) {
          const lower = name.toLowerCase()
          let catId = categoryIds.get(lower)
          if (!catId) {
            catId = createId()
            categoryIds.set(lower, catId)
            insertCategory.run(catId, name, null, now)
          }
          insertWordCategory.run(wordId, catId)
          linkedCategories++
        }
      }
    }

    for (const [key, value] of Object.entries(initialStats)) insertStat.run(key, value)
  })

  seed()

  console.log(`  🏛️  Created parent deck: "${ROOT_DECK_NAME}"`)
  console.log(`  📂 Created sub-decks: ${subDecks.map((s) => s.name).join(', ')}`)
  console.log(`  🏷️  Created ${categoryIds.size} categories and ${linkedCategories.toLocaleString('en-US')} word links`)
  console.log(`\n🎉 Seed completed successfully!`)
  console.log(`   Total words in database: ${totalWords.toLocaleString('en-US')}`)
  console.log(`   Root deck: "${ROOT_DECK_NAME}"`)
  console.log(`   Sub-decks: ${subDecks.map((s) => s.name).join(', ')}`)
  console.log(`   SRS cards / review logs: 0 (100% fresh start)`)
}

main()
  .then(() => sqlite.close())
  .catch((e) => {
    console.error('SEED FAILED:', e)
    try { sqlite.close() } catch {}
    process.exit(1)
  })
