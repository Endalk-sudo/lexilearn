// LexiLearn API routes — all server-side logic lives here.
// Single file with route handlers; called from client via fetch().

import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { deck, category, wordCategory, word, srsCard, reviewLog, appStat, errorLog, practiceMaterial, mentorProject, mentorBranch, mentorNode, mentorAttempt, mentorErrorCard, mentorProfile, mentorSkillMastery, mentorKnowledge, mentorWeeklyReport, mentorTurn, pronunciationAttempt, naturalnessAttempt, mentorSession } from '@/db/schema'
import { eq, gte, lte, and, isNull, asc, desc, sql, inArray, exists } from 'drizzle-orm'
import { calculateSm2, type Grade } from '@/lib/srs'
import { clampLimit, decodeCursor, encodeCursor } from '@/lib/paging'
import { dayKey, daysBetween } from '@/lib/date'
import { dailyChallengeKey, DAILY_CHALLENGE_TITLES, type DailyChallengeKey } from '@/features/today/lib/gamification'
import { createId } from '@/db/id'
import { z } from 'zod'
import type { WordDTO, SrsCardDTO, CategoryDTO } from '@/lib/api'
import { getStats, setStat, wordHasNoSrsCard, getDashboardStats, getAnalytics, addXpTx, recordReviewStatsTx, type SqliteTx } from '@/server/stats'
import { assertSameOrigin } from '@/server/csrf'
import { createRateLimiter, isRateLimited } from '@/server/rate-limit'
import { isLanAiAllowed, safeLocalBaseUrl } from '@/server/url-guard'
import { generateNextNode, evaluateAttempt, getMentorOverview, ensureMentorSeed, buildWeeklyCoachReport, evaluatePronunciation, evaluateNaturalness } from '@/features/coach/server/mentor-agent'

// ---------- Helpers ----------

/** Rows per deck-detail page, and the hard ceiling a caller may request. */
const DECK_PAGE_SIZE = 30
const DECK_PAGE_MAX = 100

// Reads get a much larger budget than writes: scrolling, search debounce and
// the nav poller are chatty, while the host allowlist already blocks
// cross-site scraping. This exists to stop a runaway client loop, not to gate
// normal use.
const readLimiter = createRateLimiter(60_000, 1200)

async function fetchCategoriesForWords(wordIds: string[]): Promise<Map<string, CategoryDTO[]>> {
  const map = new Map<string, CategoryDTO[]>()
  if (wordIds.length === 0) return map
  const rows = await db.select({
    wordId: wordCategory.wordId,
    id: category.id,
    name: category.name,
    color: category.color,
  }).from(wordCategory)
    .innerJoin(category, eq(wordCategory.categoryId, category.id))
    .where(inArray(wordCategory.wordId, wordIds))
    .orderBy(asc(category.name))

  for (const r of rows) {
    const list = map.get(r.wordId)
    const dto: CategoryDTO = { id: r.id, name: r.name, color: r.color }
    if (list) list.push(dto)
    else map.set(r.wordId, [dto])
  }
  return map
}

async function getDeckAndDescendantIds(targetDeckId: string): Promise<string[]> {
  const allDecks = await db.select({ id: deck.id, parentId: deck.parentId }).from(deck)
  const childMap = new Map<string, string[]>()
  for (const d of allDecks) {
    if (d.parentId) {
      const list = childMap.get(d.parentId) ?? []
      list.push(d.id)
      childMap.set(d.parentId, list)
    }
  }
  const result: string[] = []
  const visited = new Set<string>()
  const queue = [targetDeckId]
  while (queue.length > 0) {
    const curr = queue.shift()!
    // A corrupted parentId cycle (only reachable by editing the DB directly)
    // would otherwise loop forever and hang the request.
    if (visited.has(curr)) continue
    visited.add(curr)
    result.push(curr)
    const children = childMap.get(curr)
    if (children) queue.push(...children)
  }
  return result
}

function parseWord(w: typeof word.$inferSelect, categories: CategoryDTO[] = []): WordDTO {
  return {
    id: w.id,
    word: w.word,
    pos: w.pos,
    ipa: w.ipa,
    syllables: w.syllables ? safeParse(w.syllables, []) : [],
    cefr: w.cefr,
    definitions: w.definitions ? safeParse(w.definitions, []) : [],
    examples: w.examples ? safeParse(w.examples, []) : [],
    synonyms: w.synonyms ? safeParse(w.synonyms, []) : [],
    antonyms: w.antonyms ? safeParse(w.antonyms, []) : [],
    etymology: w.etymology,
    amharic: w.amharic,
    deckId: w.deckId,
    categories,
  }
}

function safeParse<T>(s: string, fallback: T): T {
  try { return JSON.parse(s) as T } catch { return fallback }
}

function toSrsDto(c: typeof srsCard.$inferSelect): SrsCardDTO {
  return {
    wordId: c.wordId,
    easeFactor: c.easeFactor,
    interval: c.interval,
    repetitions: c.repetitions,
    nextReview: c.nextReview.toISOString(),
    lastReviewed: c.lastReviewed ? c.lastReviewed.toISOString() : null,
    status: c.status,
    totalReviews: c.totalReviews,
    correctReviews: c.correctReviews,
  }
}

/**
 * Card read, card upsert, review log and gamification counters in ONE
 * transaction. Previously the reads awaited before the writes, so two
 * concurrent grades could both read the old card and double-log the review
 * (and double-award XP) while one card update overwrote the other.
 * Returns false when the word does not exist.
 */
function submitReview(wordId: string, grade: Grade, mode: string = 'review'): boolean {
  return db.transaction((tx) => {
    const wordRow = tx.select().from(word).where(eq(word.id, wordId)).get()
    if (!wordRow) return false
    const existing = tx.select().from(srsCard).where(eq(srsCard.wordId, wordId)).get()

    const baseCard = existing
      ? {
          easeFactor: existing.easeFactor,
          interval: existing.interval,
          repetitions: existing.repetitions,
          lastReviewed: existing.lastReviewed,
          totalReviews: existing.totalReviews,
          correctReviews: existing.correctReviews,
          status: existing.status,
          nextReview: existing.nextReview,
        }
      : {
          easeFactor: 2.5,
          interval: 0,
          repetitions: 0,
          lastReviewed: null,
          totalReviews: 0,
          correctReviews: 0,
          status: 'new' as const,
          nextReview: new Date(),
        }

    const updated = calculateSm2(baseCard, grade)

    tx.insert(srsCard).values({
      wordId,
      easeFactor: updated.easeFactor,
      interval: updated.interval,
      repetitions: updated.repetitions,
      lastReviewed: updated.lastReviewed,
      nextReview: updated.nextReview,
      status: updated.status,
      totalReviews: updated.totalReviews,
      correctReviews: updated.correctReviews,
    }).onConflictDoUpdate({
      target: srsCard.wordId,
      set: {
        easeFactor: updated.easeFactor,
        interval: updated.interval,
        repetitions: updated.repetitions,
        lastReviewed: updated.lastReviewed,
        nextReview: updated.nextReview,
        status: updated.status,
        totalReviews: updated.totalReviews,
        correctReviews: updated.correctReviews,
      },
    }).run()

    tx.insert(reviewLog).values({
      wordId,
      word: wordRow.word,
      deckId: wordRow.deckId,
      grade,
      mode,
      isCorrect: grade >= 3,
    }).run()

    recordReviewStatsTx(tx, grade)
    return true
  })
}

/** Cap on a single bulk import. Without it, `addWords` accepts an arbitrarily
 *  large array and each row was its own implicit transaction, so a single
 *  request could pin the local server for seconds and bloat the WAL. */
const MAX_BULK_WORDS = 1000

type BulkWord = {
  word: string; pos?: string; ipa?: string; definition?: string
  example?: string; cefr?: string; synonyms?: string; antonyms?: string; amharic?: string
  category?: string; categories?: string | string[]
}

function extractCategoryNames(w: BulkWord): string[] {
  const list: string[] = []
  if (typeof w.category === 'string' && w.category.trim()) {
    list.push(...w.category.split(/[|,]/).map((s) => s.trim()).filter(Boolean))
  }
  if (Array.isArray(w.categories)) {
    for (const c of w.categories) {
      if (typeof c === 'string' && c.trim()) list.push(...c.split(/[|,]/).map((s) => s.trim()).filter(Boolean))
    }
  } else if (typeof w.categories === 'string' && w.categories.trim()) {
    list.push(...w.categories.split(/[|,]/).map((s) => s.trim()).filter(Boolean))
  }
  return [...new Set(list)].slice(0, 20)
}

/**
 * Resolve category names to ids in bulk: one SELECT for the whole table, one
 * INSERT per genuinely new name. The old per-word helper ran a
 * case-insensitive SELECT (which defeats the name index) per category per word
 * — up to 2000 statements inside a 1000-word import's write lock.
 * Matching stays case-insensitive, keyed by lowercase name.
 */
function resolveCategoryIds(tx: SqliteTx, names: string[]): Map<string, string> {
  const byLower = new Map<string, string>()
  const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))]
  if (wanted.length === 0) return byLower
  for (const row of tx.select().from(category).all()) {
    const key = row.name.toLowerCase()
    if (!byLower.has(key)) byLower.set(key, row.id)
  }
  for (const name of wanted) {
    const key = name.toLowerCase()
    if (!byLower.has(key)) {
      const id = createId()
      tx.insert(category).values({ id, name }).run()
      byLower.set(key, id)
    }
  }
  return byLower
}

/** Map one loose word payload to an insert row. `synonyms`/`antonyms` accept
 *  pipe- or comma-separated lists (the UI label says so), split and cleaned here.
 *  Display casing is preserved; dedupe stays case-insensitive at the call site. */
function toWordRow(w: BulkWord, deckId: string) {
  const splitList = (s?: string) => {
    const value = s?.trim()
    return value ? JSON.stringify(value.split(/[|,]/).map((x) => x.trim()).filter(Boolean)) : null
  }
  const text = (s?: string | null) => {
    const value = s?.trim()
    return value ? value : null
  }
  const cefrNorm = w.cefr?.trim().toUpperCase() || null
  const pos = text(w.pos)
  const definition = text(w.definition)
  const cats = extractCategoryNames(w)
  return {
    id: createId(),
    word: w.word.trim(),
    pos,
    ipa: text(w.ipa),
    definitions: definition ? JSON.stringify([{ pos: pos ?? 'n.', text: definition }]) : null,
    examples: text(w.example) ? JSON.stringify([text(w.example)]) : null,
    syllables: null,
    cefr: cefrNorm,
    synonyms: splitList(w.synonyms),
    antonyms: splitList(w.antonyms),
    etymology: null,
    amharic: text(w.amharic),
    category: cats[0] ?? null,
    deckId,
  }
}

async function createCustomDeck(name: string, description: string, words: BulkWord[], parentId?: string | null) {
  const deckId = createId()
  const validWords = words.filter((w) => w.word && w.word.trim())

  // De-duplicate within the import itself (same deck is brand new, so no
  // existing words to collide with).
  const seen = new Set<string>()
  const uniqueWords = validWords.filter((w) => {
    const key = w.word.trim().toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  const rows = uniqueWords.map((w) => ({ row: toWordRow(w, deckId), rawCats: extractCategoryNames(w) }))

  // One transaction for the deck and all of its words: a failure part-way
  // through used to leave an empty deck behind with no way to tell.
  db.transaction((tx) => {
    tx.insert(deck).values({ id: deckId, name, description, isCustom: true, parentId: parentId ?? null }).run()
    if (rows.length) {
      tx.insert(word).values(rows.map((r) => r.row)).run()
      // Categories resolved once for the whole import (see addWords) instead
      // of a SELECT per category per word inside the write lock.
      const catIdsByName = resolveCategoryIds(tx, rows.flatMap((r) => r.rawCats))
      for (const r of rows) {
        const catIds = r.rawCats
          .map((c) => catIdsByName.get(c.trim().toLowerCase()))
          .filter((id): id is string => !!id)
        if (catIds.length) {
          tx.insert(wordCategory).values(catIds.map((cid) => ({ wordId: r.row.id, categoryId: cid }))).run()
        }
      }
    }
  })

  return { id: deckId, count: rows.length, skipped: validWords.length - uniqueWords.length }
}

// ============================================================
//  GET /api/lexilearn?action=...
// ============================================================
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const action = url.searchParams.get('action') || ''
  const deckId = url.searchParams.get('deckId')
  const categoryId = url.searchParams.get('categoryId')
  // Reads are still protected: cross-site GETs must not be able to scrape the
  // local database, and an unbounded `limit` must not turn one request into a
  // full-table scan. `limit` uses the same clamp as the paged deck endpoint.
  const blocked = assertSameOrigin(req)
  if (blocked) return blocked
  if (readLimiter.check('get')) {
    return NextResponse.json({ error: 'Rate limit exceeded. Try again later.' }, { status: 429 })
  }
  const limit = clampLimit(url.searchParams.get('limit'), 20, 100)
  const query = (url.searchParams.get('query') || '').slice(0, 200)

  try {
    switch (action) {
      case 'categories': {
        const catRows = await db.select().from(category).orderBy(asc(category.name))
        const now = new Date()

        const wordCounts = await db.select({
          categoryId: wordCategory.categoryId,
          total: sql<number>`count(distinct ${wordCategory.wordId})`,
        }).from(wordCategory).groupBy(wordCategory.categoryId)
        const wordCountMap = new Map(wordCounts.map((c) => [c.categoryId, c.total]))

        const dueCounts = await db.select({
          categoryId: wordCategory.categoryId,
          total: sql<number>`count(distinct ${wordCategory.wordId})`,
        }).from(wordCategory)
          .innerJoin(srsCard, eq(wordCategory.wordId, srsCard.wordId))
          .where(lte(srsCard.nextReview, now))
          .groupBy(wordCategory.categoryId)
        const dueCountMap = new Map(dueCounts.map((c) => [c.categoryId, c.total]))

        const newCounts = await db.select({
          categoryId: wordCategory.categoryId,
          total: sql<number>`count(distinct ${wordCategory.wordId})`,
        }).from(wordCategory)
          .innerJoin(word, eq(wordCategory.wordId, word.id))
          .where(wordHasNoSrsCard())
          .groupBy(wordCategory.categoryId)
        const newCountMap = new Map(newCounts.map((c) => [c.categoryId, c.total]))

        return NextResponse.json(catRows.map((c) => ({
          id: c.id,
          name: c.name,
          color: c.color,
          wordCount: wordCountMap.get(c.id) ?? 0,
          dueCount: dueCountMap.get(c.id) ?? 0,
          newCount: newCountMap.get(c.id) ?? 0,
        })), { headers: { 'Cache-Control': 'private, max-age=60' } })
      }

      case 'due': {
        // Kept as part of the public API surface: the e2e suite smoke-tests it
        // directly, and it is the deck-agnostic variant of `reviewable`.
        const now = new Date()
        const categoryCondition = categoryId
          ? exists(
              db.select({ d: sql`1` })
                .from(wordCategory)
                .where(and(eq(wordCategory.wordId, word.id), eq(wordCategory.categoryId, categoryId)))
            )
          : undefined
        const deckIds = deckId ? await getDeckAndDescendantIds(deckId) : null
        const deckCondition = deckIds ? inArray(word.deckId, deckIds) : undefined
        const rows = await db.select({ c: srsCard, w: word }).from(srsCard)
          .innerJoin(word, eq(srsCard.wordId, word.id))
          .where(and(lte(srsCard.nextReview, now), deckCondition, categoryCondition))
          .orderBy(asc(srsCard.nextReview))
          .limit(limit)
        const catMap = await fetchCategoriesForWords(rows.map((r) => r.w.id))
        return NextResponse.json(rows.map((r) => ({ word: parseWord(r.w, catMap.get(r.w.id) ?? []), srs: toSrsDto(r.c) })))
      }

      case 'new': {
        // Truly new words only (no SRS card yet), filtered and limited in SQL.
        // The old JS filter fetched `limit * 3` rows first, so it silently
        // stopped returning anything once a deck outgrew the window (B1).
        const categoryCondition = categoryId
          ? exists(
              db.select({ d: sql`1` })
                .from(wordCategory)
                .where(and(eq(wordCategory.wordId, word.id), eq(wordCategory.categoryId, categoryId)))
            )
          : undefined
        const deckIds = deckId ? await getDeckAndDescendantIds(deckId) : null
        const deckCondition = deckIds ? inArray(word.deckId, deckIds) : undefined
        const rows = await db.select({ w: word }).from(word)
          .where(and(wordHasNoSrsCard(), deckCondition, categoryCondition))
          .orderBy(asc(word.createdAt))
          .limit(limit)
        const catMap = await fetchCategoriesForWords(rows.map((r) => r.w.id))
        return NextResponse.json(rows.map((r) => ({ word: parseWord(r.w, catMap.get(r.w.id) ?? []), srs: null })))
      }

      case 'reviewable': {
        // Due cards only — fresh words come from ?action=new. The old filter
        // under-fetched (a `limit * 2` scan) AND let fresh cards leak in,
        // duplicating the same word across both queues (B1).
        const now = new Date()
        const categoryCondition = categoryId
          ? exists(
              db.select({ d: sql`1` })
                .from(wordCategory)
                .where(and(eq(wordCategory.wordId, word.id), eq(wordCategory.categoryId, categoryId)))
            )
          : undefined
        const deckIds = deckId ? await getDeckAndDescendantIds(deckId) : null
        const deckCondition = deckIds ? inArray(word.deckId, deckIds) : undefined
        const rows = await db.select({ c: srsCard, w: word }).from(srsCard)
          .innerJoin(word, eq(srsCard.wordId, word.id))
          .where(and(lte(srsCard.nextReview, now), deckCondition, categoryCondition))
          .orderBy(asc(srsCard.nextReview))
          .limit(limit)
        const catMap = await fetchCategoriesForWords(rows.map((r) => r.w.id))
        return NextResponse.json(rows.map((r) => ({ word: parseWord(r.w, catMap.get(r.w.id) ?? []), srs: toSrsDto(r.c) })))
      }

      case 'decks': {
        const deckRows = await db.select().from(deck).orderBy(asc(deck.createdAt))
        const counts = await db.select({ deckId: word.deckId, total: sql<number>`count(*)` }).from(word).groupBy(word.deckId)
        const countByDeck = new Map(counts.map((c) => [c.deckId, c.total]))

        // Build child map for tree hierarchy & recursive counts
        const childMap = new Map<string, string[]>()
        for (const d of deckRows) {
          if (d.parentId) {
            const list = childMap.get(d.parentId) ?? []
            list.push(d.id)
            childMap.set(d.parentId, list)
          }
        }

        const getDescendantWordCount = (dId: string, seen: Set<string> = new Set()): number => {
          // A parentId cycle (rare, but possible after a concurrent move)
          // must not recurse until the stack overflows.
          if (seen.has(dId)) return 0
          seen.add(dId)
          let total = countByDeck.get(dId) ?? 0
          const children = childMap.get(dId)
          if (children) {
            for (const childId of children) total += getDescendantWordCount(childId, seen)
          }
          return total
        }

        return NextResponse.json(deckRows.map((d) => ({
          id: d.id,
          name: d.name,
          description: d.description,
          isCustom: d.isCustom,
          parentId: d.parentId,
          wordCount: getDescendantWordCount(d.id),
          directWordCount: countByDeck.get(d.id) ?? 0,
          subDeckCount: childMap.get(d.id)?.length ?? 0,
          createdAt: d.createdAt,
        })), { headers: { 'Cache-Control': 'private, max-age=15' } })
      }

      case 'deck': {
        if (!deckId) return NextResponse.json({ error: 'deckId required' }, { status: 400 })
        const deckRow = await db.select().from(deck).where(eq(deck.id, deckId)).get()
        if (!deckRow) return NextResponse.json({ error: 'not found' }, { status: 404 })

        // ---- Paged word list (keyset cursor) ----
        // A deck can hold 500+ words, so the list is served a page at a time.
        // `limit + 1` is fetched to learn whether another page exists without a
        // second COUNT query.
        const pageLimit = clampLimit(url.searchParams.get('limit'), DECK_PAGE_SIZE, DECK_PAGE_MAX)
        const cursor = decodeCursor(url.searchParams.get('cursor'))
        const searchTerm = query.trim().toLowerCase()

        // Same fields the deck filter box used to scan in JS: the word itself,
        // its definitions/examples (raw JSON text — a typed query is never JSON
        // punctuation, so no false matches) and the Amharic translation.
        const searchCondition = searchTerm
          ? sql`(
              instr(lower(${word.word}), ${searchTerm}) > 0
              or instr(lower(coalesce(${word.amharic}, '')), ${searchTerm}) > 0
              -- Search the JSON *values*, not the serialized keys: the old
              -- check matched every word when querying "text" or "pos".
              or exists (
                select 1 from json_each(coalesce(${word.definitions}, '[]')) as jd
                where instr(lower(coalesce(json_extract(jd.value, '$.text'), '')), ${searchTerm}) > 0
              )
              or exists (
                select 1 from json_each(coalesce(${word.examples}, '[]')) as je
                where instr(lower(je.value), ${searchTerm}) > 0
              )
            )`
          : undefined
        const categoryCondition = categoryId
          ? exists(
              db.select({ d: sql`1` })
                .from(wordCategory)
                .where(and(eq(wordCategory.wordId, word.id), eq(wordCategory.categoryId, categoryId)))
            )
          : undefined
        // Row-value comparison: strictly after (createdAt, id). Anchoring on the
        // last row actually sent keeps the window stable when words are added
        // while the reader scrolls, unlike OFFSET.
        const cursorCondition = cursor
          ? sql`(${word.createdAt}, ${word.id}) > (${cursor.createdAt}, ${cursor.id})`
          : undefined

        const wordRows = await db.select({ w: word, srs: srsCard }).from(word)
          .leftJoin(srsCard, eq(srsCard.wordId, word.id))
          .where(and(eq(word.deckId, deckId), searchCondition, categoryCondition, cursorCondition))
          .orderBy(asc(word.createdAt), asc(word.id))
          .limit(pageLimit + 1)

        const hasMore = wordRows.length > pageLimit
        const page = hasMore ? wordRows.slice(0, pageLimit) : wordRows
        const catMap = await fetchCategoriesForWords(page.map((r) => r.w.id))

        // Counts the client used to derive by scanning the full loaded array —
        // which would silently report page-sized numbers once paginated.
        const filterCondition = and(searchCondition, categoryCondition)
        const [[totalRow], [filteredRow], [masteredRow]] = await Promise.all([
          db.select({ n: sql<number>`count(*)` }).from(word).where(eq(word.deckId, deckId)),
          db.select({ n: sql<number>`count(*)` }).from(word).where(and(eq(word.deckId, deckId), filterCondition)),
          db.select({ n: sql<number>`count(*)` }).from(word)
            .innerJoin(srsCard, eq(srsCard.wordId, word.id))
            .where(and(eq(word.deckId, deckId), eq(srsCard.status, 'mastered'))),
        ])

        const allDecks = await db.select({ id: deck.id, name: deck.name, parentId: deck.parentId, isCustom: deck.isCustom }).from(deck)
        const deckById = new Map(allDecks.map((d) => [d.id, d]))

        // Ancestors chain (root down to parent)
        const ancestors: { id: string; name: string }[] = []
        let currP = deckRow.parentId
        const visited = new Set<string>()
        while (currP && deckById.has(currP) && !visited.has(currP)) {
          visited.add(currP)
          const p = deckById.get(currP)!
          ancestors.unshift({ id: p.id, name: p.name })
          currP = p.parentId
        }

        // Sub-decks with recursive word counts
        const childDecks = allDecks.filter((d) => d.parentId === deckId)
        const wordCounts = await db.select({ deckId: word.deckId, total: sql<number>`count(*)` }).from(word).groupBy(word.deckId)
        const countMap = new Map(wordCounts.map((c) => [c.deckId, c.total]))

        const childMap = new Map<string, string[]>()
        for (const d of allDecks) {
          if (d.parentId) {
            const list = childMap.get(d.parentId) ?? []
            list.push(d.id)
            childMap.set(d.parentId, list)
          }
        }
        const getSubDeckTotalWords = (dId: string, seen: Set<string> = new Set()): number => {
          if (seen.has(dId)) return 0
          seen.add(dId)
          let total = countMap.get(dId) ?? 0
          const ch = childMap.get(dId)
          if (ch) {
            for (const c of ch) total += getSubDeckTotalWords(c, seen)
          }
          return total
        }

        const subDecks = childDecks.map((cd) => ({
          id: cd.id,
          name: cd.name,
          isCustom: cd.isCustom,
          wordCount: getSubDeckTotalWords(cd.id),
        }))

        const lastRow = page[page.length - 1]
        return NextResponse.json({
          id: deckRow.id,
          name: deckRow.name,
          description: deckRow.description,
          isCustom: deckRow.isCustom,
          parentId: deckRow.parentId,
          parent: deckRow.parentId && deckById.has(deckRow.parentId) ? { id: deckRow.parentId, name: deckById.get(deckRow.parentId)!.name } : null,
          ancestors,
          subDecks,
          words: page.map((r) => ({ ...parseWord(r.w, catMap.get(r.w.id) ?? []), srs: r.srs ? toSrsDto(r.srs) : null })),
          total: totalRow?.n ?? 0,
          filteredTotal: filteredRow?.n ?? 0,
          masteredCount: masteredRow?.n ?? 0,
          nextCursor: hasMore && lastRow ? encodeCursor({ createdAt: lastRow.w.createdAt.getTime(), id: lastRow.w.id }) : null,
        }, { headers: { 'Cache-Control': 'private, max-age=15' } })
      }

      case 'dashboard': {
        const stats = await getDashboardStats()
        return NextResponse.json(stats, { headers: { 'Cache-Control': 'private, max-age=15' } })
      }

      case 'analytics': {
        const analytics = await getAnalytics()
        return NextResponse.json(analytics, { headers: { 'Cache-Control': 'private, max-age=60' } })
      }

      case 'settings': {
        const sStats = await getStats([
          'ttsVoice', 'ttsRate', 'dailyGoal', 'theme', 'autoSpeak', 'studyText',
          'aiProvider', 'openRouterApiKey', 'openRouterModel',
          'geminiApiKey', 'geminiModel', 'ollamaBaseUrl', 'ollamaModel',
        ])
        const studyText = sStats.get('studyText')
        const env = process.env
        const rawOrKey = sStats.get('openRouterApiKey') || env.OPENROUTER_API_KEY || ''
        const rawGeminiKey = sStats.get('geminiApiKey') || env.GEMINI_API_KEY || ''

        const maskKey = (key: string) => {
          if (!key) return ''
          if (key.length <= 8) return '••••••••'
          return `${key.slice(0, 4)}...${key.slice(-4)}`
        }

        return NextResponse.json({
          ttsVoice: sStats.get('ttsVoice') ?? '',
          ttsRate: parseFloat(sStats.get('ttsRate') ?? '1') || 1,
          dailyGoal: parseInt(sStats.get('dailyGoal') ?? '20', 10) || 20,
          theme: sStats.get('theme') ?? 'system',
          autoSpeak: (sStats.get('autoSpeak') ?? 'false') === 'true',
          studyText: studyText === 'large' || studyText === 'largest' ? studyText : 'comfortable',
          aiProvider: (sStats.get('aiProvider') || env.AI_PROVIDER || 'auto'),
          openRouterApiKey: maskKey(rawOrKey),
          hasOpenRouterKey: rawOrKey.length > 0,
          openRouterModel: sStats.get('openRouterModel') || env.OPENROUTER_MODEL || 'google/gemini-2.5-flash',
          geminiApiKey: maskKey(rawGeminiKey),
          hasGeminiKey: rawGeminiKey.length > 0,
          geminiModel: sStats.get('geminiModel') || env.GEMINI_MODEL || 'gemini-2.5-flash',
          ollamaBaseUrl: sStats.get('ollamaBaseUrl') || env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
          ollamaModel: sStats.get('ollamaModel') || env.OLLAMA_MODEL || 'qwen3:8b',
        }, { headers: { 'Cache-Control': 'private, max-age=60' } })
      }

      // These actions write to SQLite and/or call a (possibly paid) AI
      // provider. They are POST-only so the CSRF guard and rate limiter cover
      // them, and a prefetch or an <img> tag cannot trigger them. See the POST
      // switch below for their implementations.
      case 'mentorOverview':
      case 'mentorProfile':
      case 'mentorNodeNext':
      case 'mentorWeeklyReport':
      case 'ollamaStatus':
        return NextResponse.json({ error: 'This action requires POST' }, { status: 405 })

      case 'mentorBranch': {
        const branchId = url.searchParams.get('branchId')
        if (!branchId) return NextResponse.json({ error: 'branchId required' }, { status: 400 })
        const branchRow = await db.query.mentorBranch.findFirst({ where: eq(mentorBranch.id, branchId), with: { project: true, nodes: { with: { attempts: { with: { feedback: true } } } } } })
        if (!branchRow) return NextResponse.json({ error: 'branch not found' }, { status: 404 })
        // RQB has no per-relation orderBy; mirror Prisma's asc sort in JS
        const branch = {
          ...branchRow,
          nodes: [...(branchRow.nodes ?? [])].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
        }
        for (const n of branch.nodes) n.attempts = [...(n.attempts ?? [])].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
        return NextResponse.json(branch)
      }

      case 'mentorDueErrors': {
        const errors = await db.select().from(mentorErrorCard).where(lte(mentorErrorCard.dueAt, new Date())).orderBy(asc(mentorErrorCard.dueAt)).limit(30)
        return NextResponse.json(errors)
      }

      case 'mentorPronunciationHistory': {
        const items = await db.select().from(pronunciationAttempt).orderBy(desc(pronunciationAttempt.createdAt)).limit(20)
        return NextResponse.json(items.map(x=>({id:x.id,target:x.target,transcript:x.transcript,accuracy:x.accuracy,missingWords:safeParse(x.missingWords,[]),extraWords:safeParse(x.extraWords,[]),feedback:safeParse(x.feedback,{}),createdAt:x.createdAt})))
      }

      case 'mentorNaturalnessHistory': {
        const items = await db.select().from(naturalnessAttempt).orderBy(desc(naturalnessAttempt.createdAt)).limit(20)
        return NextResponse.json(items.map(x=>({id:x.id,input:x.input,score:x.score,verdict:x.verdict,native:x.native,alternatives:safeParse(x.alternatives,[]),explanation:x.explanation,createdAt:x.createdAt})))
      }

      case 'practiceWords': {
        // Practice modes (dictation, endless deck study) must not dead-end
        // when every card is scheduled for tomorrow. This returns words in
        // scope regardless of SRS state, shuffled so repeats vary.
        const deckIds = deckId ? await getDeckAndDescendantIds(deckId) : null
        const deckCondition = deckIds ? inArray(word.deckId, deckIds) : undefined
        const categoryCondition = categoryId
          ? exists(
              db.select({ d: sql`1` })
                .from(wordCategory)
                .where(and(eq(wordCategory.wordId, word.id), eq(wordCategory.categoryId, categoryId)))
            )
          : undefined
        const rows = await db.select().from(word)
          .where(and(deckCondition, categoryCondition))
          .orderBy(sql`random()`)
          .limit(limit)
        const catMap = await fetchCategoriesForWords(rows.map((w) => w.id))
        return NextResponse.json(rows.map((w) => parseWord(w, catMap.get(w.id) ?? [])))
      }

      case 'starred': {
        // The dictionary's "Starred" filter is a localStorage set of words, not
        // a DB column, so the client sends it back. Previously the filter ran
        // over an empty result list unless the user also typed a query, which
        // made the chip look broken.
        const raw = url.searchParams.get('words') || ''
        const words = [...new Set(raw.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean))].slice(0, 300)
        if (!words.length) return NextResponse.json([])
        const rows = await db.select().from(word)
          .where(inArray(sql`lower(${word.word})`, words))
          .orderBy(asc(word.word))
        const catMap = await fetchCategoriesForWords(rows.map((w) => w.id))
        return NextResponse.json(rows.map((w) => parseWord(w, catMap.get(w.id) ?? [])))
      }

      case 'search': {
        if (!query.trim()) return NextResponse.json([])
        const q = query.trim().toLowerCase()
        // instr() instead of LIKE: a literal "%" or "_" typed into the search
        // box is a LIKE wildcard, so searching for one used to return 20
        // arbitrary words. instr() has no wildcard semantics to escape.
        // Prefix matches rank first, then alphabetical; cap raised to 50 so
        // the result count label stops lying on bigger dictionaries.
        const words = await db.select().from(word)
          .where(sql`instr(lower(${word.word}), lower(${q})) > 0`)
          .orderBy(sql`case when instr(lower(${word.word}), lower(${q})) = 1 then 0 else 1 end`, asc(word.word))
          .limit(50)
        const catMap = await fetchCategoriesForWords(words.map((w) => w.id))
        return NextResponse.json(words.map((w) => parseWord(w, catMap.get(w.id) ?? [])))
      }

      default:
        return NextResponse.json({ error: 'unknown action' }, { status: 400 })
    }
  } catch (e) {
    console.error('API GET error:', e)
    // Don't leak internal error details to the client in production.
    const message = process.env.NODE_ENV === 'production' ? 'Internal server error' : (e instanceof Error ? e.message : 'unknown error')
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

// ---------- Validation (POST bodies) ----------
const ReviewBody = z.object({
  wordId: z.string().min(1),
  grade: z.union([z.literal(0), z.literal(3), z.literal(4), z.literal(5)]),
  mode: z.string().max(32).optional(),
})


const SettingsPatch = z.object({
  ttsVoice: z.string().max(300).optional(),
  ttsRate: z.number().min(0.5).max(2).optional(),
  dailyGoal: z.number().int().min(1).max(50).optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  autoSpeak: z.boolean().optional(),
  studyText: z.enum(['comfortable', 'large', 'largest']).optional(),
  aiProvider: z.enum(['auto', 'ollama', 'openrouter', 'gemini']).optional(),
  openRouterApiKey: z.string().max(500).optional(),
  openRouterModel: z.string().max(100).optional(),
  geminiApiKey: z.string().max(500).optional(),
  geminiModel: z.string().max(100).optional(),
  ollamaBaseUrl: z.string().max(500).optional(),
  ollamaModel: z.string().max(100).optional(),
})

// Bulk-import shapes. `words` is capped so one request cannot pin the local
// server (see MAX_BULK_WORDS); every field is length-bounded so a stray
// megabyte in a textarea cannot reach the database.
const BulkWordSchema = z.object({
  word: z.string().min(1).max(200),
  pos: z.string().max(50).optional(),
  ipa: z.string().max(200).optional(),
  definition: z.string().max(2000).optional(),
  example: z.string().max(2000).optional(),
  cefr: z.string().max(10).optional(),
  synonyms: z.string().max(2000).optional(),
  antonyms: z.string().max(2000).optional(),
  amharic: z.string().max(500).optional(),
  category: z.string().max(200).optional(),
  categories: z.union([z.string(), z.array(z.string().max(100))]).optional(),
})

const CreateDeckBody = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  parentId: z.string().min(1).nullable().optional(),
  words: z.array(BulkWordSchema).max(MAX_BULK_WORDS),
})

const SetDeckParentBody = z.object({
  deckId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
})

const AddWordsBody = z.object({
  deckId: z.string().min(1),
  words: z.array(BulkWordSchema).min(1).max(MAX_BULK_WORDS),
})

const AddWordBody = z.object({
  deckId: z.string().min(1),
  word: z.string().min(1).max(200),
  pos: z.string().max(50).optional(),
  ipa: z.string().max(200).optional(),
  definition: z.string().max(2000).optional(),
  example: z.string().max(2000).optional(),
  cefr: z.string().max(10).optional(),
  synonyms: z.string().max(2000).optional(),
  antonyms: z.string().max(2000).optional(),
  amharic: z.string().max(500).optional(),
  categoryIds: z.array(z.string().min(1)).max(50).optional(),
  categories: z.array(z.string().max(100)).max(20).optional(),
})

const UpdateWordBody = z.object({
  wordId: z.string().min(1),
  word: z.string().min(1).max(200).optional(),
  pos: z.string().max(50).nullable().optional(),
  ipa: z.string().max(200).nullable().optional(),
  definition: z.string().max(2000).optional(),
  example: z.string().max(2000).optional(),
  cefr: z.string().max(10).nullable().optional(),
  synonyms: z.string().max(2000).optional(),
  antonyms: z.string().max(2000).optional(),
  amharic: z.string().max(500).nullable().optional(),
  categoryIds: z.array(z.string().min(1)).max(50).optional(),
})

const UpdateDeckBody = z.object({
  deckId: z.string().min(1),
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  parentId: z.string().nullable().optional(),
})

const CreateCategoryBody = z.object({
  name: z.string().min(1).max(100),
  color: z.string().max(50).nullable().optional(),
})

const RenameCategoryBody = z.object({
  categoryId: z.string().min(1),
  name: z.string().min(1).max(100),
})

const CategoryIdBody = z.object({ categoryId: z.string().min(1) })

const SetWordCategoriesBody = z.object({
  wordId: z.string().min(1),
  categoryIds: z.array(z.string().min(1)).max(50),
})

const IdBody = z.object({ wordId: z.string().min(1) })
const DeckIdBody = z.object({ deckId: z.string().min(1) })

const ClaimChallengeBody = z.object({
  key: z.enum(['sprint', 'recall', 'streak']),
})

const MentorProjectBody = z.object({
  name: z.string().min(1).max(200),
  goal: z.string().max(2000).optional(),
})

const MentorBranchBody = z.object({
  projectId: z.string().min(1),
  title: z.string().min(1).max(300),
  focusTag: z.string().min(1).max(100),
  mode: z.enum(['drill', 'scenario', 'challenge', 'review', 'question', 'exam']).optional(),
  difficultyCeiling: z.number().int().min(1).max(5).optional(),
  locked: z.boolean().optional(),
})

const MentorNextBody = z.object({ branchId: z.string().min(1) })

const MentorAttemptBody = z.object({
  nodeId: z.string().min(1),
  answer: z.string().min(1).max(10_000),
  confidence: z.number().int().min(1).max(5).optional(),
  timeMs: z.number().int().min(0).max(86_400_000).optional(),
  keystrokes: z.number().int().min(0).max(100_000).optional(),
  hintLevel: z.number().int().min(0).max(4).optional(),
  selfCorrect: z.string().max(10_000).optional(),
})

const MentorHintBody = z.object({
  nodeId: z.string().min(1),
  level: z.number().int().min(1).max(4).optional(),
})

const MentorSelfCorrectBody = z.object({
  attemptId: z.string().min(1),
  correction: z.string().max(10_000).optional(),
})

const MentorForkBody = z.object({
  nodeId: z.string().min(1),
  title: z.string().max(300).optional(),
  focusTag: z.string().max(100).optional(),
  mode: z.enum(['drill', 'scenario', 'challenge', 'review', 'question', 'exam']).optional(),
  difficultyCeiling: z.number().int().min(1).max(5).optional(),
})

const MentorExplainBody = z.object({
  query: z.string().min(1).max(4000),
  context: z.string().max(10_000).optional(),
})

const MentorPronunciationBody = z.object({
  target: z.string().min(1).max(2000),
  transcript: z.string().min(1).max(2000),
})

const MentorNaturalnessBody = z.object({ input: z.string().min(1).max(10_000) })

const MentorBody = z.object({
  mode: z.enum(['practice', 'writing', 'conversation', 'explain']),
  words: z.array(z.object({
    word: z.string().min(1).max(200),
    definition: z.string().max(2000).optional(),
    amharic: z.string().max(500).optional(),
  })).max(500).optional(),
  practiceType: z.enum(['cloze', 'rewrite', 'error_correction', 'use_in_paragraph', 'discussion']).optional(),
  count: z.number().int().min(1).max(50).optional(),
  level: z.string().max(50).optional(),
  text: z.string().min(1).max(10_000).optional(),
  targetWords: z.array(z.string().min(1).max(200)).max(50).optional(),
  scenario: z.string().max(200).optional(),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(4000) })).max(50).optional(),
  start: z.boolean().optional(),
  query: z.string().min(1).max(4000).optional(),
  context: z.string().max(10_000).optional(),
  title: z.string().max(200).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).superRefine((v, ctx) => {
  // The prompt builders read these with `!`; a missing value used to reach
  // `undefined.slice()` and return a 500 instead of a 400.
  if (v.mode === 'writing' && !v.text?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['text'], message: 'text is required for writing mode' })
  }
  if (v.mode === 'explain' && !v.query?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['query'], message: 'query is required for explain mode' })
  }
})

// ============================================================
//  POST /api/lexilearn?action=...   body = JSON
// ============================================================
export async function POST(req: NextRequest) {
  // Reject cross-site writes before anything touches the database. A browser
  // on any website can POST to this endpoint; without this, a one-line form
  // could wipe the user's study history (see src/server/csrf.ts).
  const blocked = assertSameOrigin(req)
  if (blocked) return blocked

  // One bucket for the whole local app. Never key on X-Forwarded-For: it is a
  // client-controlled header, so rotating it defeats the limiter entirely.
  if (isRateLimited('post')) {
    return NextResponse.json({ error: 'Rate limit exceeded. Try again later.' }, { status: 429 })
  }

  const url = new URL(req.url)
  const action = url.searchParams.get('action') || ''
  let body: unknown = {}
  try { body = await req.json() } catch {}

  try {
    switch (action) {
      case 'review': {
        const parsed = ReviewBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'wordId and a valid grade (0, 3, 4 or 5) required' }, { status: 400 })
        const { wordId, grade, mode: reviewMode = 'review' } = parsed.data
        if (!submitReview(wordId, grade, reviewMode)) {
          return NextResponse.json({ error: 'word not found' }, { status: 404 })
        }
        return NextResponse.json({ ok: true })
      }

      case 'createDeck': {
        const parsed = CreateDeckBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'name and words required' }, { status: 400 })
        const result = await createCustomDeck(parsed.data.name, parsed.data.description ?? '', parsed.data.words, parsed.data.parentId)
        return NextResponse.json(result)
      }

      case 'setDeckParent': {
        const parsed = SetDeckParentBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'deckId and parentId required' }, { status: 400 })
        const { deckId: dId, parentId: pId } = parsed.data
        const targetDeck = await db.select().from(deck).where(eq(deck.id, dId)).get()
        if (!targetDeck) return NextResponse.json({ error: 'deck not found' }, { status: 404 })
        if (!targetDeck.isCustom) return NextResponse.json({ error: 'Cannot move bundled decks' }, { status: 403 })

        if (pId) {
          if (pId === dId) return NextResponse.json({ error: 'A deck cannot be its own parent' }, { status: 400 })
          const parentDeck = await db.select().from(deck).where(eq(deck.id, pId)).get()
          if (!parentDeck) return NextResponse.json({ error: 'parent deck not found' }, { status: 404 })
          const descendants = await getDeckAndDescendantIds(dId)
          if (descendants.includes(pId)) {
            return NextResponse.json({ error: 'Cannot move a deck under one of its own sub-decks' }, { status: 400 })
          }
        }
        await db.update(deck).set({ parentId: pId ?? null }).where(eq(deck.id, dId))
        return NextResponse.json({ ok: true })
      }

      case 'updateDeck': {
        const parsed = UpdateDeckBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'invalid deck payload' }, { status: 400 })
        const { deckId: id, name, description, parentId } = parsed.data
        const row = await db.select().from(deck).where(eq(deck.id, id)).get()
        if (!row) return NextResponse.json({ error: 'deck not found' }, { status: 404 })
        if (!row.isCustom) return NextResponse.json({ error: 'This bundled deck is read-only.' }, { status: 403 })
        const patch: Record<string, unknown> = {}
        if (name !== undefined) {
          const trimmed = name.trim()
          if (!trimmed) return NextResponse.json({ error: 'Deck name cannot be empty' }, { status: 400 })
          patch.name = trimmed
        }
        if (description !== undefined) patch.description = description?.trim() || null
        if (parentId !== undefined) {
          if (parentId) {
            if (parentId === id) return NextResponse.json({ error: 'A deck cannot be its own parent' }, { status: 400 })
            const parent = await db.select({ id: deck.id }).from(deck).where(eq(deck.id, parentId)).get()
            if (!parent) return NextResponse.json({ error: 'parent deck not found' }, { status: 404 })
            const descendants = await getDeckAndDescendantIds(id)
            if (descendants.includes(parentId)) {
              return NextResponse.json({ error: 'Cannot move a deck under one of its own sub-decks' }, { status: 400 })
            }
          }
          patch.parentId = parentId ?? null
        }
        if (Object.keys(patch).length) {
          await db.update(deck).set(patch).where(eq(deck.id, id))
        }
        return NextResponse.json({ ok: true })
      }

      case 'addWords': {
        const parsed = AddWordsBody.safeParse(body)
        if (!parsed.success) {
          const tooMany = parsed.error.issues.some((i) => i.code === 'too_big')
          return NextResponse.json(
            { error: tooMany ? `at most ${MAX_BULK_WORDS} words per import` : 'deckId and words array required' },
            { status: 400 }
          )
        }
        const deckRow = await db.select().from(deck).where(eq(deck.id, parsed.data.deckId)).get()
        if (!deckRow) return NextResponse.json({ error: 'deck not found' }, { status: 404 })
        if (!deckRow.isCustom) return NextResponse.json({ error: 'This bundled deck is read-only.' }, { status: 403 })

        const validWords = parsed.data.words.filter((w) => w.word && w.word.trim())
        if (validWords.length === 0) {
          return NextResponse.json({ error: 'No valid words found — every row was empty.' }, { status: 400 })
        }

        // Check for duplicates already in the deck so we can report them
        // instead of failing the entire import on a constraint violation.
        const deckWords = await db.select({ word: word.word }).from(word).where(eq(word.deckId, parsed.data.deckId)).all()
        const existing = new Set(deckWords.map((r) => r.word.toLowerCase()))
        const duplicates: string[] = []
        const toInsert = validWords.filter((w) => {
          const key = w.word.trim().toLowerCase()
          if (existing.has(key)) { duplicates.push(key); return false }
          existing.add(key) // also catch duplicates within the same import
          return true
        })

        if (toInsert.length === 0) {
          return NextResponse.json(
            { error: `All ${duplicates.length} word(s) already exist in this deck`, duplicates },
            { status: 409 }
          )
        }

        const rows = toInsert.map((w) => ({ row: toWordRow(w, parsed.data.deckId), rawCats: extractCategoryNames(w) }))
        try {
          db.transaction((tx) => {
            tx.insert(word).values(rows.map((r) => r.row)).run()
          // Categories resolved once for the whole import (see
          // resolveCategoryIds) instead of a SELECT per category per word
          // inside the write lock.
          const catIdsByName = resolveCategoryIds(tx, rows.flatMap((r) => r.rawCats))
          for (const r of rows) {
            const catIds = r.rawCats
              .map((c) => catIdsByName.get(c.trim().toLowerCase()))
              .filter((id): id is string => !!id)
            if (catIds.length) {
              tx.insert(wordCategory).values(catIds.map((cid) => ({ wordId: r.row.id, categoryId: cid }))).run()
            }
            }
          })
        } catch (e) {
          if (e instanceof Error && /unique constraint failed/i.test(e.message)) {
            return NextResponse.json(
              { error: 'Another import added the same word(s) first. Reload the deck and try again.', duplicates },
              { status: 409 }
            )
          }
          throw e
        }
        return NextResponse.json({
          count: rows.length,
          skipped: duplicates.length,
          duplicates: duplicates.length ? duplicates : undefined,
        })
      }

      case 'deleteDeck': {
        const parsed = DeckIdBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'deckId required' }, { status: 400 })
        const id = parsed.data.deckId
        // Bundled decks (the CEFR A1–B2 hierarchy and its sub-decks) ship
        // with the offline seed and must not be deletable — only custom decks.
        const deckRow = await db.select().from(deck).where(eq(deck.id, id)).get()
        if (!deckRow) return NextResponse.json({ error: 'deck not found' }, { status: 404 })
        if (!deckRow.isCustom) return NextResponse.json({ error: 'This deck ships with the app and cannot be deleted.' }, { status: 403 })
        const allIds = await getDeckAndDescendantIds(id)
        // One transaction, not N: each statement was its own WAL checkpoint,
        // and a failure part-way left a half-deleted tree. FK cascades still
        // remove the words, cards and links.
        db.transaction((tx) => {
          // ReviewLog has no FK: without this, deleting a deck left its whole
          // history in analytics, accuracy and the heatmap.
          tx.delete(reviewLog).where(inArray(reviewLog.deckId, allIds)).run()
          for (const targetId of allIds.reverse()) {
            tx.delete(deck).where(eq(deck.id, targetId)).run()
          }
          const agg = tx.select({
            n: sql<number>`count(*)`,
            c: sql<number>`sum(case when "isCorrect" then 1 else 0 end)`,
          }).from(reviewLog).get()
          const set = (key: string, value: string) =>
            tx.insert(appStat).values({ key, value })
              .onConflictDoUpdate({ target: appStat.key, set: { value } }).run()
          set('totalReviews', String(agg?.n ?? 0))
          set('totalCorrect', String(agg?.c ?? 0))
        })
        return NextResponse.json({ ok: true })
      }


      case 'claimChallenge': {
        const parsed = ClaimChallengeBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'unknown challenge' }, { status: 400 })
        // The client must claim today's challenge, not whichever reward is
        // easiest. Without this check a streak-holder could always claim the
        // "Show Up" reward while the UI was showing a sprint they never did.
        const currentChallenge = dailyChallengeKey()
        if (parsed.data.key !== currentChallenge) {
          return NextResponse.json(
            { error: `Today's challenge is ${DAILY_CHALLENGE_TITLES[currentChallenge]}` },
            { status: 400 }
          )
        }
        const today = dayKey(new Date())
        const start = new Date(); start.setHours(0, 0, 0, 0)
        const end = new Date(); end.setHours(23, 59, 59, 999)
        // Two numbers, not every row of the day: the old code shipped all of
        // today's full log rows into JS just to count them.
        const [dayAgg] = await db.select({
          // Distinct words: the sprint says "10 words", not "10 attempts".
          total: sql<number>`count(distinct ${reviewLog.wordId})`,
          correct: sql<number>`sum(case when "isCorrect" then 1 else 0 end)`,
        }).from(reviewLog).where(and(gte(reviewLog.reviewedAt, start), lte(reviewLog.reviewedAt, end)))
        const dayTotal = dayAgg?.total ?? 0
        const dayCorrect = dayAgg?.correct ?? 0

        // Awarding XP and marking the challenge claimed is one read-modify-write;
        // doing it in a transaction stops a double-click from paying out twice.
        const outcome = db.transaction((tx) => {
          const get = (key: string, fallback = '') =>
            tx.select().from(appStat).where(eq(appStat.key, key)).get()?.value ?? fallback
          const set = (key: string, value: string) => {
            tx.insert(appStat).values({ key, value })
              .onConflictDoUpdate({ target: appStat.key, set: { value } }).run()
          }

          if (get('challengeClaimedDate', '') === today) return { alreadyClaimed: true as const, reward: 0 }

          const targets: Record<DailyChallengeKey, { progress: number; target: number; reward: number }> = {
            sprint: { progress: dayTotal, target: 10, reward: 35 },
            recall: { progress: dayCorrect, target: 8, reward: 40 },
            // A session today, not merely a streak carried over from yesterday.
            streak: { progress: get('lastSessionDate') === today ? 1 : 0, target: 1, reward: 25 },
          }
          const challenge = targets[currentChallenge]
          if (!challenge || challenge.progress < challenge.target) return { incomplete: true as const }

          addXpTx(tx, challenge.reward)
          set('challengeClaimedDate', today)
          return { alreadyClaimed: false as const, reward: challenge.reward }
        })

        if ('incomplete' in outcome) return NextResponse.json({ error: 'Challenge is not complete yet' }, { status: 400 })
        if (outcome.alreadyClaimed) return NextResponse.json({ ok: true, xpAwarded: 0, alreadyClaimed: true })
        return NextResponse.json({ ok: true, xpAwarded: outcome.reward, alreadyClaimed: false })
      }

      case 'repairStreak': {
        const today = dayKey(new Date())
        // Same read-modify-write as claimChallenge: the shield has a cooldown,
        // so two clicks in quick succession must not both consume it.
        const result = db.transaction((tx) => {
          const get = (key: string, fallback = '') =>
            tx.select().from(appStat).where(eq(appStat.key, key)).get()?.value ?? fallback
          const set = (key: string, value: string) => {
            tx.insert(appStat).values({ key, value })
              .onConflictDoUpdate({ target: appStat.key, set: { value } }).run()
          }

          const lastSession = get('lastSessionDate', '')
          if (!lastSession) return { error: 'No streak shield available' } as const
          const usedDate = get('streakShieldUsedDate', '')
          if (usedDate) {
            const used = new Date(usedDate + 'T00:00:00')
            const nowDay = new Date(today + 'T00:00:00')
            const cooldown = Math.max(0, 7 - daysBetween(used, nowDay))
            if (cooldown > 0) return { error: `Streak shield recharges in ${cooldown} day${cooldown === 1 ? '' : 's'}` } as const
          }
          const last = new Date(lastSession + 'T00:00:00')
          const now = new Date(today + 'T00:00:00')
          const gap = daysBetween(last, now)
          if (gap <= 1) {
            return { error: 'Your streak does not need repair' } as const
          }
          if (gap !== 2) {
            return { error: 'The shield only forgives one missed day; this streak has expired.' } as const
          }

          const repaired = Math.max(1, (parseInt(get('streak', '0'), 10) || 0) + 1)
          set('streak', String(repaired))
          if (repaired > (parseInt(get('longestStreak', '0'), 10) || 0)) set('longestStreak', String(repaired))
          set('lastSessionDate', today)
          set('streakShieldUsedDate', today)
          return { streak: repaired } as const
        })

        if ('error' in result) return NextResponse.json({ ok: false, error: result.error }, { status: 400 })
        return NextResponse.json({ ok: true, streak: result.streak })
      }

      case 'updateSettings': {
        const parsed = SettingsPatch.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'invalid settings payload' }, { status: 400 })
        const patch = parsed.data
        if (patch.ttsVoice !== undefined) await setStat('ttsVoice', patch.ttsVoice)
        if (patch.ttsRate !== undefined) await setStat('ttsRate', String(patch.ttsRate))
        if (patch.dailyGoal !== undefined) await setStat('dailyGoal', String(patch.dailyGoal))
        if (patch.theme !== undefined) await setStat('theme', patch.theme)
        if (patch.autoSpeak !== undefined) await setStat('autoSpeak', String(patch.autoSpeak))
        if (patch.studyText !== undefined) await setStat('studyText', patch.studyText)
        if (patch.aiProvider !== undefined) await setStat('aiProvider', patch.aiProvider)
        // A masked value echoed back by Settings must never overwrite the real
        // key. Short keys are masked with bullets, not "...".
        const isMasked = (v: string) => v.includes('...') || v.includes('•')
        if (patch.openRouterApiKey !== undefined && !isMasked(patch.openRouterApiKey)) {
          await setStat('openRouterApiKey', patch.openRouterApiKey.trim())
        }
        if (patch.openRouterModel !== undefined) await setStat('openRouterModel', patch.openRouterModel.trim())
        if (patch.geminiApiKey !== undefined && !isMasked(patch.geminiApiKey)) {
          await setStat('geminiApiKey', patch.geminiApiKey.trim())
        }
        if (patch.geminiModel !== undefined) await setStat('geminiModel', patch.geminiModel.trim())
        if (patch.ollamaBaseUrl !== undefined) {
          // Never persist an arbitrary URL: it would route every later mentor
          // prompt (and the learner's answers) to an attacker-controlled host.
          let base: string
          try {
            base = safeLocalBaseUrl(patch.ollamaBaseUrl, isLanAiAllowed())
          } catch (e) {
            return NextResponse.json({ error: (e as Error).message }, { status: 400 })
          }
          await setStat('ollamaBaseUrl', base)
        }
        if (patch.ollamaModel !== undefined) await setStat('ollamaModel', patch.ollamaModel.trim())
        return NextResponse.json({ ok: true })
      }

      case 'testAiConnection': {
        const TestAiSchema = z.object({
          provider: z.enum(['ollama', 'openrouter', 'gemini']),
          apiKey: z.string().optional(),
          model: z.string().optional(),
          baseUrl: z.string().optional(),
        })
        const parsed = TestAiSchema.safeParse(body)
        if (!parsed.success) return NextResponse.json({ ok: false, message: 'Invalid test payload' }, { status: 400 })
        const { testAiConnection, getAiConfig } = await import('@/features/coach/server/ai-provider')
        let apiKey = parsed.data.apiKey
        if (!apiKey || apiKey.includes('...')) {
          const cfg = await getAiConfig()
          apiKey = parsed.data.provider === 'openrouter' ? cfg.openRouterApiKey : cfg.geminiApiKey
        }
        let baseUrl = parsed.data.baseUrl
        if (parsed.data.provider === 'ollama' && baseUrl) {
          try {
            baseUrl = safeLocalBaseUrl(baseUrl, isLanAiAllowed())
          } catch (e) {
            return NextResponse.json({ ok: false, message: (e as Error).message }, { status: 400 })
          }
        }
        const result = await testAiConnection({
          provider: parsed.data.provider,
          apiKey,
          model: parsed.data.model,
          baseUrl,
        })
        return NextResponse.json(result)
      }

      case 'addWord': {
        const parsed = AddWordBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'deckId and word required' }, { status: 400 })
        const { deckId, ...fields } = parsed.data
        const wordKey = fields.word.trim().toLowerCase()
        if (!wordKey) return NextResponse.json({ error: 'Word cannot be empty' }, { status: 400 })
        try {
          const inserted = db.transaction((tx) => {
            const deckRow = tx.select().from(deck).where(eq(deck.id, deckId)).get()
            if (!deckRow) return null
            if (!deckRow.isCustom) return { readonly: true }
            // Case-insensitive: display casing is preserved, so `eq` on the
            // raw column would miss "Abate" vs "abate".
            const existing = tx.select({ id: word.id }).from(word)
              .where(and(eq(word.deckId, deckId), sql`lower(${word.word}) = lower(${wordKey})`)).get()
            if (existing) return { duplicate: true }
            const newWord = tx.insert(word).values(toWordRow(fields, deckId)).returning({ id: word.id }).get()
            let catIds = fields.categoryIds ?? []
            if (fields.categories && fields.categories.length) {
              const byLower = resolveCategoryIds(tx, fields.categories)
              const extraIds = fields.categories
                .map((c) => byLower.get(c.trim().toLowerCase()))
                .filter((id): id is string => !!id)
              catIds = [...new Set([...catIds, ...extraIds])]
            }
            if (catIds.length) {
              // Ignore stale ids instead of failing the whole insert on an FK
              // violation (the old code turned any DB error into "duplicate").
              const valid = new Set(
                tx.select({ id: category.id }).from(category)
                  .where(inArray(category.id, catIds)).all().map((r) => r.id)
              )
              const rows = catIds.filter((cid) => valid.has(cid))
              if (rows.length) {
                tx.insert(wordCategory).values(rows.map((cid) => ({ wordId: newWord.id, categoryId: cid }))).run()
              }
            }
            return newWord
          })
          if (!inserted) return NextResponse.json({ error: 'deck not found' }, { status: 404 })
          if ('readonly' in inserted) {
            return NextResponse.json({ error: 'This bundled deck is read-only.' }, { status: 403 })
          }
          if ('duplicate' in inserted) {
            return NextResponse.json({ error: `"${wordKey}" already exists in this deck` }, { status: 409 })
          }
          return NextResponse.json({ id: inserted.id })
        } catch (e) {
          // Only a unique-constraint violation means duplicate. Everything
          // else (disk, schema, FK) is a real failure and must not be blamed
          // on the user as "already exists".
          if (e instanceof Error && /unique constraint failed/i.test(e.message)) {
            return NextResponse.json({ error: `"${wordKey}" already exists in this deck` }, { status: 409 })
          }
          throw e
        }
      }

      case 'updateWord': {
        const parsed = UpdateWordBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'invalid word payload' }, { status: 400 })
        const { wordId, word: nextWord, pos, ipa, definition, example, cefr, synonyms, antonyms, amharic, categoryIds } = parsed.data
        const existing = await db.select().from(word).where(eq(word.id, wordId)).get()
        if (!existing) return NextResponse.json({ error: 'word not found' }, { status: 404 })
        const ownerDeck = await db.select({ isCustom: deck.isCustom }).from(deck).where(eq(deck.id, existing.deckId)).get()
        if (ownerDeck && !ownerDeck.isCustom) {
          return NextResponse.json({ error: 'This word belongs to a bundled, read-only deck.' }, { status: 403 })
        }
        if (categoryIds !== undefined && categoryIds.length) {
          const found = await db.select({ id: category.id }).from(category).where(inArray(category.id, categoryIds)).all()
          const valid = new Set(found.map((c) => c.id))
          const unknown = categoryIds.filter((id) => !valid.has(id))
          if (unknown.length) {
            return NextResponse.json({ error: 'One or more categories no longer exist. Reopen the editor and try again.' }, { status: 400 })
          }
        }
        const splitList = (s: string) => JSON.stringify(s.split(/[|,]/).map((x) => x.trim()).filter(Boolean))
        const text = (s?: string | null) => {
          const value = s?.trim()
          return value ? value : null
        }
        // Every optional field distinguishes "not sent" (undefined) from
        // "cleared" (''/null). The old code stored '' for cleared fields and
        // left them untouched when the client omitted them, so the edit dialog
        // could never actually remove a definition or translation.
        const data: Record<string, unknown> = {}
        if (nextWord !== undefined) {
          const trimmed = nextWord.trim()
          if (!trimmed) return NextResponse.json({ error: 'Word cannot be empty' }, { status: 400 })
          const clash = await db.select({ id: word.id }).from(word)
            .where(and(
              eq(word.deckId, existing.deckId),
              sql`lower(${word.word}) = lower(${trimmed})`,
              sql`${word.id} <> ${wordId}`,
            )).get()
          if (clash) return NextResponse.json({ error: `"${trimmed}" already exists in this deck` }, { status: 409 })
          data.word = trimmed
        }
        if (pos !== undefined) data.pos = text(pos)
        if (ipa !== undefined) data.ipa = text(ipa)
        if (definition !== undefined) {
          const value = text(definition)
          data.definitions = value ? JSON.stringify([{ pos: text(pos) ?? existing.pos ?? 'n.', text: value }]) : null
        }
        if (example !== undefined) { const value = text(example); data.examples = value ? JSON.stringify([value]) : null }
        if (cefr !== undefined) data.cefr = cefr?.trim().toUpperCase() || null
        if (synonyms !== undefined) data.synonyms = text(synonyms) ? splitList(synonyms) : null
        if (antonyms !== undefined) data.antonyms = text(antonyms) ? splitList(antonyms) : null
        if (amharic !== undefined) data.amharic = text(amharic)

        db.transaction((tx) => {
          if (Object.keys(data).length) tx.update(word).set(data).where(eq(word.id, wordId)).run()
          if (categoryIds !== undefined) {
            tx.delete(wordCategory).where(eq(wordCategory.wordId, wordId)).run()
            if (categoryIds.length) {
              tx.insert(wordCategory).values(categoryIds.map((cid) => ({ wordId, categoryId: cid }))).run()
            }
          }
        })
        // Return the saved word so the deck list can patch that one row in
        // place. With a paged list, refetching the deck would drop the reader
        // back to page 1 and lose their scroll position.
        const updated = await db.select().from(word).where(eq(word.id, wordId)).get()
        if (!updated) return NextResponse.json({ ok: true })
        // Always read the real category rows back. The previous shortcut
        // returned `{ name: categoryId }`, so saving an edit replaced the
        // badges in the deck row with raw ids until the next full reload.
        const updatedCats = (await fetchCategoriesForWords([wordId])).get(wordId) ?? []
        return NextResponse.json({ ok: true, word: parseWord(updated, updatedCats) })
      }

      case 'createCategory': {
        const parsed = CreateCategoryBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'category name required' }, { status: 400 })
        const name = parsed.data.name.trim()
        if (!name) return NextResponse.json({ error: 'Category name cannot be empty' }, { status: 400 })
        const existing = await db.select().from(category).where(sql`lower(${category.name}) = lower(${name})`).get()
        if (existing) return NextResponse.json({ id: existing.id })
        const id = createId()
        await db.insert(category).values({ id, name, color: parsed.data.color ?? null })
        return NextResponse.json({ id })
      }

      case 'renameCategory': {
        const parsed = RenameCategoryBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'categoryId and name required' }, { status: 400 })
        const name = parsed.data.name.trim()
        const clash = await db.select({ id: category.id }).from(category)
          .where(and(sql`lower(${category.name}) = lower(${name})`, sql`${category.id} <> ${parsed.data.categoryId}`))
          .get()
        if (clash) return NextResponse.json({ error: `A category named "${name}" already exists` }, { status: 409 })
        await db.update(category).set({ name }).where(eq(category.id, parsed.data.categoryId))
        return NextResponse.json({ ok: true })
      }

      case 'deleteCategory': {
        const parsed = CategoryIdBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'categoryId required' }, { status: 400 })
        await db.delete(category).where(eq(category.id, parsed.data.categoryId))
        return NextResponse.json({ ok: true })
      }

      case 'setWordCategories': {
        const parsed = SetWordCategoriesBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'wordId and categoryIds required' }, { status: 400 })
        const { wordId, categoryIds } = parsed.data
        if (categoryIds.length) {
          const found = await db.select({ id: category.id }).from(category).where(inArray(category.id, categoryIds)).all()
          const valid = new Set(found.map((c) => c.id))
          if (categoryIds.some((id) => !valid.has(id))) {
            return NextResponse.json({ error: 'One or more categories no longer exist.' }, { status: 400 })
          }
        }
        db.transaction((tx) => {
          tx.delete(wordCategory).where(eq(wordCategory.wordId, wordId)).run()
          if (categoryIds.length) {
            tx.insert(wordCategory).values(categoryIds.map((cid) => ({ wordId, categoryId: cid }))).run()
          }
        })
        return NextResponse.json({ ok: true })
      }

      case 'deleteWord': {
        const parsed = IdBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'wordId required' }, { status: 400 })
        const row = await db.select({ deckId: word.deckId }).from(word).where(eq(word.id, parsed.data.wordId)).get()
        if (!row) return NextResponse.json({ error: 'word not found' }, { status: 404 })
        const ownerDeck = await db.select({ isCustom: deck.isCustom }).from(deck).where(eq(deck.id, row.deckId)).get()
        if (ownerDeck && !ownerDeck.isCustom) {
          return NextResponse.json({ error: 'This word belongs to a bundled, read-only deck.' }, { status: 403 })
        }
        // The UI promises the history goes with the word; ReviewLog has no FK,
        // so remove it explicitly and recompute the totals that drive accuracy.
        db.transaction((tx) => {
          tx.delete(reviewLog).where(eq(reviewLog.wordId, parsed.data.wordId)).run()
          tx.delete(word).where(eq(word.id, parsed.data.wordId)).run()
          const agg = tx.select({
            n: sql<number>`count(*)`,
            c: sql<number>`sum(case when "isCorrect" then 1 else 0 end)`,
          }).from(reviewLog).get()
          const set = (key: string, value: string) =>
            tx.insert(appStat).values({ key, value })
              .onConflictDoUpdate({ target: appStat.key, set: { value } }).run()
          set('totalReviews', String(agg?.n ?? 0))
          set('totalCorrect', String(agg?.c ?? 0))
        })
        return NextResponse.json({ ok: true })
      }

      case 'reset': {
        // "Reset all progress" now covers the AI Coach too — leaving months of
        // mentor conversations, skill mastery and weekly reports behind while
        // wiping XP read as a bug to users. F-504.
        //
        // Word data (Deck/Word/SrsCard-free vocabulary) is deliberately
        // preserved. mentorKnowledge is preserved as well: it is seeded
        // reference content, not user progress, and deleting it would force a
        // full re-embed of the RAG index on the next mentor request.
        //
        // Deleting mentorProject cascades branch -> node -> attempt -> feedback
        // (see onDelete in db/schema.ts); everything below is FK-less and has
        // to be cleared explicitly.
        const mentorTables = [
          pronunciationAttempt, naturalnessAttempt, mentorWeeklyReport,
          mentorSkillMastery, mentorErrorCard, mentorTurn, mentorSession,
          practiceMaterial, errorLog, mentorProfile, mentorProject,
        ]
        // Only progress counters are reset. Settings live in the same table —
        // including the user's AI provider keys — and deleting them as a side
        // effect of "reset progress" silently lost credentials (F-505).
        const progressKeys = [
          'streak', 'longestStreak', 'lastSessionDate', 'totalXp',
          'totalReviews', 'totalCorrect', 'achievements',
          'streakShieldUsedDate', 'challengeClaimedDate', 'xpDayKey', 'xpToday',
        ]
        const initialStats: Record<string, string> = {
          streak: '0', longestStreak: '0', lastSessionDate: '', totalXp: '0',
          totalReviews: '0', totalCorrect: '0', achievements: '[]',
          streakShieldUsedDate: '', challengeClaimedDate: '', xpDayKey: '', xpToday: '0',
        }
        db.transaction((tx) => {
          tx.delete(reviewLog).run()
          tx.delete(srsCard).run()
          tx.delete(appStat).where(inArray(appStat.key, progressKeys)).run()
          for (const t of mentorTables) tx.delete(t).run()

          tx.insert(appStat).values(
            Object.entries(initialStats).map(([key, value]) => ({ key, value }))
          ).onConflictDoUpdate({ target: appStat.key, set: { value: sql`excluded.value` } }).run()
          // The mentor profile row is a singleton (id = 1); getMentorOverview
          // recreates it via ensureMentorSeed, but seeding it here keeps the
          // post-reset state identical to a fresh install.
          tx.insert(mentorProfile).values({ id: 1 }).run()
        })
        return NextResponse.json({ ok: true })
      }

      case 'mentorIndexKnowledge': {
        // Was a GET, which meant a browser prefetch — or the service worker
        // caching it — could trigger a full re-embed of the knowledge index.
        // It writes, so it is a POST like every other mutation.
        await ensureMentorSeed()
        const { ollamaEmbed } = await import('@/features/coach/server/ollama')
        const chunks = await db.select().from(mentorKnowledge).where(isNull(mentorKnowledge.embedding))
        let indexed = 0
        for (const c of chunks) {
          try { const [vec] = await ollamaEmbed(`${c.title}. ${c.content}`); if (vec?.length) { await db.update(mentorKnowledge).set({ embedding: JSON.stringify(vec) }).where(eq(mentorKnowledge.id, c.id)); indexed++ } } catch {}
        }
        return NextResponse.json({ ok:true, indexed, total:chunks.length })
      }

      case 'mentorExplain': {
        const parsed = MentorExplainBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error:'query required' }, { status:400 })
        const { buildExplainPrompt, ollamaChat, MENTOR_SYSTEM } = await import('@/features/coach/server/ollama')
        const response = await ollamaChat([{ role:'system', content:MENTOR_SYSTEM }, { role:'user', content:buildExplainPrompt(parsed.data.query.trim(), parsed.data.context) }])
        return NextResponse.json({ response })
      }

      // Read-shaped actions that also seed rows or call a provider are POSTs:
      // that keeps the CSRF guard and rate limiter in front of every write.
      case 'mentorOverview': {
        await ensureMentorSeed()
        return NextResponse.json(await getMentorOverview())
      }

      case 'mentorProfile': {
        await ensureMentorSeed()
        const [profile, mastery] = await Promise.all([
          db.select().from(mentorProfile).where(eq(mentorProfile.id, 1)).get(),
          db.select().from(mentorSkillMastery).orderBy(asc(mentorSkillMastery.mastery)),
        ])
        return NextResponse.json({ profile, mastery })
      }

      case 'mentorNodeNext': {
        const parsed = MentorNextBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'branchId required' }, { status: 400 })
        return NextResponse.json(await generateNextNode(parsed.data.branchId))
      }

      case 'ollamaStatus': {
        const { checkOllamaStatus } = await import('@/features/coach/server/ollama')
        return NextResponse.json(await checkOllamaStatus())
      }

      case 'mentorProject': {
        const parsed = MentorProjectBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'name required' }, { status: 400 })
        const projectRows = await db.insert(mentorProject).values({ name: parsed.data.name.trim(), goal: parsed.data.goal?.trim() || null }).returning()
        return NextResponse.json(projectRows[0])
      }

      case 'mentorBranch': {
        const parsed = MentorBranchBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'projectId, title and focusTag required' }, { status: 400 })
        const { projectId, title, focusTag, mode = 'drill', difficultyCeiling = 3, locked = true } = parsed.data
        const branchRows = await db.insert(mentorBranch).values({ projectId, title, focusTag, mode, difficultyCeiling, locked }).returning()
        return NextResponse.json(branchRows[0])
      }

      case 'mentorNext': {
        const parsed = MentorNextBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'branchId required' }, { status: 400 })
        const node = await generateNextNode(parsed.data.branchId)
        return NextResponse.json(node)
      }

      case 'mentorWeeklyReport': {
        const force = typeof body === 'object' && body !== null && (body as { force?: unknown }).force === true
        const result = await buildWeeklyCoachReport(force)
        return NextResponse.json(result)
      }

      case 'mentorPronunciation': {
        const parsed = MentorPronunciationBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({error:'target and transcript required'},{status:400})
        return NextResponse.json(await evaluatePronunciation(parsed.data.target.trim(), parsed.data.transcript.trim()))
      }

      case 'mentorNaturalness': {
        const parsed = MentorNaturalnessBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({error:'input required'},{status:400})
        return NextResponse.json(await evaluateNaturalness(parsed.data.input.trim()))
      }

      case 'mentorAttempt': {
        const parsed = MentorAttemptBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'nodeId and answer required' }, { status: 400 })
        const { nodeId, answer, confidence, timeMs, keystrokes, hintLevel = 0, selfCorrect } = parsed.data
        const node = await db.select().from(mentorNode).where(eq(mentorNode.id, nodeId)).get()
        if (!node) return NextResponse.json({ error: 'node not found' }, { status: 404 })
        const attemptRows = await db.insert(mentorAttempt).values({ nodeId, branchId: node.branchId, answer: answer.trim(), confidence, timeMs, keystrokes, hintLevel, selfCorrect: selfCorrect ?? null }).returning()
        const attempt = attemptRows[0]
        const result = await evaluateAttempt(attempt.id)
        return NextResponse.json({ attemptId: attempt.id, ...result })
      }

      case 'mentorHint': {
        const parsed = MentorHintBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'nodeId required' }, { status: 400 })
        const node = await db.select().from(mentorNode).where(eq(mentorNode.id, parsed.data.nodeId)).get()
        if (!node) return NextResponse.json({ error: 'node not found' }, { status: 404 })
        const hints = safeParse<string[]>(node.hints, [])
        const level = Math.min(Math.max(parsed.data.level ?? 1, 1), Math.max(hints.length, 1))
        return NextResponse.json({ action: 'hint', level, text: hints[level - 1] || hints[hints.length - 1] || 'Look again at the target skill.' })
      }

      case 'mentorSelfCorrect': {
        const parsed = MentorSelfCorrectBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'attemptId required' }, { status: 400 })
        const attemptRows = await db.update(mentorAttempt).set({ selfCorrect: parsed.data.correction || '' }).where(eq(mentorAttempt.id, parsed.data.attemptId)).returning()
        if (!attemptRows[0]) return NextResponse.json({ error: 'attempt not found' }, { status: 404 })
        return NextResponse.json({ ok: true, selfCorrect: attemptRows[0].selfCorrect })
      }

      case 'mentorFork': {
        const parsed = MentorForkBody.safeParse(body)
        if (!parsed.success) return NextResponse.json({ error: 'nodeId required' }, { status: 400 })
        const { nodeId, title, focusTag, mode = 'scenario', difficultyCeiling = 3 } = parsed.data
        const node = await db.select().from(mentorNode).where(eq(mentorNode.id, nodeId)).get()
        if (!node) return NextResponse.json({ error: 'node not found' }, { status: 404 })
        const parentBranch = await db.select().from(mentorBranch).where(eq(mentorBranch.id, node.branchId)).get()
        if (!parentBranch) return NextResponse.json({ error: 'branch not found' }, { status: 404 })
        const branchRows = await db.insert(mentorBranch).values({ projectId: parentBranch.projectId, parentBranchId: node.branchId, parentNodeId: node.id, title: title || `Branch from node ${node.id.slice(-4)}`, focusTag: focusTag || safeParse<string[]>(node.targetTags, [])[0] || 'naturalness', mode, difficultyCeiling, locked: true }).returning()
        return NextResponse.json(branchRows[0])
      }

      case 'mentor': {
        // Legacy free-form mentor modes remain available; the new agentic flow uses mentorNext/mentorAttempt.
        const { MENTOR_SYSTEM, ollamaChat, buildPracticePrompt, buildWritingFeedbackPrompt, buildConversationSystem, buildExplainPrompt } = await import('@/features/coach/server/ollama')
        const parsed = MentorBody.safeParse(body)
        if (!parsed.success) {
          return NextResponse.json({ error: parsed.error.issues[0]?.message || 'invalid mentor payload' }, { status: 400 })
        }
        const { mode } = parsed.data
        let responseText = ''
        if (mode === 'practice') {
          const userPrompt = buildPracticePrompt({ words: parsed.data.words ?? [], type: parsed.data.practiceType || 'cloze', count: parsed.data.count || 5, level: parsed.data.level })
          responseText = await ollamaChat([{ role:'system', content:MENTOR_SYSTEM }, { role:'user', content:userPrompt }])
        } else if (mode === 'writing') {
          responseText = await ollamaChat([{ role:'system', content:MENTOR_SYSTEM }, { role:'user', content:buildWritingFeedbackPrompt(parsed.data.text!, parsed.data.targetWords) }])
        } else if (mode === 'conversation') {
          const system = buildConversationSystem(parsed.data.scenario || 'Casual conversation practice', parsed.data.targetWords)
          const prior = parsed.data.messages ?? []
          const messages = [{role:'system' as const, content:system}, ...prior.map(m => ({role: m.role === 'user' ? 'user' as const : 'assistant' as const, content: m.content}))]
          if (parsed.data.start || prior.length === 0) messages.push({role:'user' as const, content:'Start with one short natural question and stay in character.'})
          responseText = await ollamaChat(messages, { temperature:0.8 })
        } else if (mode === 'explain') {
          responseText = await ollamaChat([{role:'system' as const, content:MENTOR_SYSTEM},{role:'user' as const, content:buildExplainPrompt(parsed.data.query!, parsed.data.context)}])
        } else return NextResponse.json({ error:'unknown mentor mode' }, {status:400})
        // Metadata is arbitrary client JSON: cap the serialised size before it
        // is persisted, just like prompt and response.
        const metadata = parsed.data.metadata ? JSON.stringify(parsed.data.metadata).slice(0, 4000) : null
        await db.insert(mentorSession).values({ mode, title: parsed.data.title || mode, prompt: JSON.stringify(parsed.data).slice(0, 2000), response: responseText.slice(0, 15000), metadata }).catch(() => {})
        return NextResponse.json({response:responseText})
      }

      default:
        return NextResponse.json({ error: 'unknown action' }, { status: 400 })
    }
  } catch (e) {
    console.error('API POST error:', e)
    // Don't leak internal error details to the client in production.
    const message = process.env.NODE_ENV === 'production' ? 'Internal server error' : (e instanceof Error ? e.message : 'unknown error')
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
