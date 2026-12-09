// Idempotent category backfill for databases seeded before categories were
// imported. Reads the bundled docs CSVs, creates any missing Category rows and
// links existing words by lowercased headword. Never deletes words or progress.
//
// Run: pnpm db:categories
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { resolveDbPath } from '../src/db/env'
import { createId } from '../src/db/id'
import { parseCsv } from '../src/features/library/lib/csv-parser'

const sqlite = new Database(resolveDbPath())
sqlite.pragma('foreign_keys = ON')

const LEVELS = ['A1', 'A2', 'B1', 'B2'] as const

function splitCategories(raw?: string): string[] {
  if (!raw?.trim()) return []
  return [...new Set(raw.split(/[|,]/).map((s) => s.trim()).filter(Boolean))]
}

function main() {
  const catByWord = new Map<string, Set<string>>()
  for (const level of LEVELS) {
    const file = path.resolve(process.cwd(), `docs/${level}_Vocabulary.csv`)
    if (!fs.existsSync(file)) throw new Error(`Missing CSV: ${file}`)
    for (const row of parseCsv(fs.readFileSync(file, 'utf8'))) {
      const word = row.word?.trim().toLowerCase()
      if (!word) continue
      const set = catByWord.get(word) ?? new Set<string>()
      for (const cat of splitCategories(row.categories)) set.add(cat)
      catByWord.set(word, set)
    }
  }

  const words = sqlite.prepare('select id, word from Word').all() as { id: string; word: string }[]
  const existingCats = sqlite
    .prepare('select id, name from Category')
    .all() as { id: string; name: string }[]
  const catIdByName = new Map(existingCats.map((c) => [c.name.toLowerCase(), c.id]))

  const insertCategory = sqlite.prepare('INSERT INTO Category (id, name, color, createdAt) VALUES (?, ?, ?, ?)')
  const findLink = sqlite.prepare('SELECT 1 FROM WordCategory WHERE wordId = ? AND categoryId = ?')
  const insertLink = sqlite.prepare('INSERT INTO WordCategory (wordId, categoryId) VALUES (?, ?)')
  const now = Date.now()

  let links = 0
  let created = 0
  sqlite.transaction(() => {
    for (const w of words) {
      const cats = catByWord.get(w.word.trim().toLowerCase())
      if (!cats) continue
      for (const name of cats) {
        const key = name.toLowerCase()
        let catId = catIdByName.get(key)
        if (!catId) {
          catId = createId()
          insertCategory.run(catId, name, null, now)
          catIdByName.set(key, catId)
          created++
        }
        if (!findLink.get(w.id, catId)) {
          insertLink.run(w.id, catId)
          links++
        }
      }
    }
  })()

  console.log(`✅ Categories: ${created} created, ${links.toLocaleString('en-US')} word links added`)
}

try {
  main()
  sqlite.close()
} catch (e) {
  console.error('CATEGORY BACKFILL FAILED:', e)
  try { sqlite.close() } catch {}
  process.exit(1)
}
