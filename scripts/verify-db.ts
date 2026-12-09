// Database integrity + smoke verification.
// Run: pnpm db:verify
//
// Unlike the old script, every check below can fail the process. It exits 1
// with a list of failures instead of printing "PASSED" unconditionally.
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { eq, sql } from 'drizzle-orm'
import { resolveDbPath } from '../src/db/env'
import * as s from '../src/db/schema'

const sqlite = new Database(resolveDbPath(), { readonly: true })
const db = drizzle(sqlite, { schema: s })

const failures: string[] = []
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

const EXPECTED_TABLES = 24

async function main() {
  console.log('Database verification\n')

  const integrity = sqlite.pragma('integrity_check', { simple: true })
  check('PRAGMA integrity_check', integrity === 'ok', String(integrity))

  const fk = sqlite.pragma('foreign_key_check') as unknown[]
  check('PRAGMA foreign_key_check', fk.length === 0, `${fk.length} violation(s)`)

  const tables = sqlite
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
    .all() as { name: string }[]
  check(`schema tables (expected ${EXPECTED_TABLES})`, tables.length === EXPECTED_TABLES, `${tables.length} found`)

  const deckCount = await db.$count(s.deck)
  check('decks exist', deckCount > 0, `${deckCount} deck(s)`)

  const wordCount = await db.$count(s.word)
  check('words exist', wordCount > 0, `${wordCount.toLocaleString('en-US')} word(s)`)

  // Custom words may legitimately omit definitions/CEFR; only the bundled
  // curated decks promise complete rows.
  const missingRequired = await db
    .select({ n: sql<number>`count(*)` })
    .from(s.word)
    .innerJoin(s.deck, eq(s.word.deckId, s.deck.id))
    .where(sql`${s.deck.isCustom} = 0 and (${s.word.word} = '' or ${s.word.definitions} is null or ${s.word.cefr} is null)`)
    .get()
  check('curated words have word/definitions/cefr', (missingRequired?.n ?? 0) === 0, `${missingRequired?.n ?? 0} incomplete`)

  const orphanWords = await db
    .select({ n: sql<number>`count(*)` })
    .from(s.word)
    .leftJoin(s.deck, eq(s.word.deckId, s.deck.id))
    .where(sql`${s.deck.id} is null`)
    .get()
  check('no orphaned words', (orphanWords?.n ?? 0) === 0, `${orphanWords?.n ?? 0} orphan(s)`)

  const duplicateWords = await db
    .select({ n: sql<number>`count(*)` })
    .from(
      db
        .select({ word: s.word.word, deckId: s.word.deckId })
        .from(s.word)
        .groupBy(s.word.word, s.word.deckId)
        .having(sql`count(*) > 1`)
        .as('dupes')
    )
    .get()
  check('no duplicate headwords within a deck', (duplicateWords?.n ?? 0) === 0, `${duplicateWords?.n ?? 0} duplicate group(s)`)

  const search = await db
    .select()
    .from(s.word)
    .where(sql`instr(lower(${s.word.word}), 'a') > 0`)
    .limit(1)
  check('search returns a result for "a"', search.length > 0)

  const orphanCards = await db
    .select({ n: sql<number>`count(*)` })
    .from(s.srsCard)
    .leftJoin(s.word, eq(s.srsCard.wordId, s.word.id))
    .where(sql`${s.word.id} is null`)
    .get()
  check('no orphaned SRS cards', (orphanCards?.n ?? 0) === 0, `${orphanCards?.n ?? 0} orphan(s)`)

  const categoryLinks = await db.$count(s.wordCategory)
  const categoryCount = await db.$count(s.category)
  console.log(`  · categories: ${categoryCount} (${categoryLinks.toLocaleString('en-US')} word links)`)

  const due = await db.$count(s.srsCard, sql`${s.srsCard.nextReview} <= ${Date.now()}`)
  console.log(`  · due cards: ${due}`)
  console.log(`  · new words: ${wordCount - (await db.$count(s.srsCard))}`)

  if (failures.length) {
    console.error(`\n❌ ${failures.length} check(s) failed: ${failures.join(', ')}`)
    process.exit(1)
  }
  console.log('\n✅ All database checks passed.')
}

main()
  .then(() => sqlite.close())
  .catch((e) => {
    console.error('VERIFICATION FAILED:', e)
    try { sqlite.close() } catch {}
    process.exit(1)
  })
