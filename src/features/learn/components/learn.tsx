'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ArrowRight, Keyboard, Volume2 } from 'lucide-react'
import { api, type CardWithWord } from '@/lib/api'
import { useAppStore } from '@/lib/store'
import { StudyScopeBanner } from '@/components/study-scope-banner'
import { PageHeader } from '@/components/layout/page-header'
import { NextStep } from '@/components/layout/next-step'
import { Button } from '@/components/ui/button'
import { WordCard } from '@/components/word-card'
import { SpellingInput } from '@/features/learn/components/spelling-input'
import { studyColClassName, useFirstCardHints, useStudyPrefs } from '@/features/study/ui/study-scale'
import { SessionComplete } from '@/components/feedback/session-complete'
import { SessionSkeleton } from '@/components/feedback/session-skeleton'
import { EmptyState } from '@/components/feedback/empty-state'
import { Checkmark } from '@/components/feedback/checkmark'
import { XpPopLayer, popXpFromElement, useXpPops } from '@/components/feedback/xp-pop'
import { speak } from '@/lib/tts'
import { buzz, playSound } from '@/lib/feel'
import { clearResume, saveResume } from '@/lib/resume'
import { GRADE_XP, type Grade } from '@/lib/srs'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { isActivationTarget, isTypingTarget } from '@/hooks/use-shortcuts'
import { gradeEnter, gradeExit, listItem, stagger, useMotionSafe } from '@/lib/motion'

type Stage = 'recall' | 'meaning' | 'spell' | 'result'

const STEPS: { id: Stage; label: string }[] = [
  { id: 'recall', label: 'Recall' },
  { id: 'meaning', label: 'Meaning' },
  { id: 'spell', label: 'Spell' },
  { id: 'result', label: 'Check' },
]

export function LearnView({
  mode = 'learn',
  deckId = null,
  deckName = null,
}: {
  // `learn` drills the global new-word queue; `deck` drills a picked deck's
  // reviewable + new cards through the same recall → meaning → spell flow.
  mode?: 'learn' | 'deck'
  deckId?: string | null
  deckName?: string | null
} = {}) {
  const [cards, setCards] = useState<CardWithWord[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [idx, setIdx] = useState(0)
  const [stage, setStage] = useState<Stage>('recall')
  const [spelling, setSpelling] = useState('')
  const [attempts, setAttempts] = useState(0)
  const [hintLevel, setHintLevel] = useState(0)
  const [wasCorrect, setWasCorrect] = useState(false)
  const [shakeKey, setShakeKey] = useState(0)
  const [ttsVoice, setTtsVoice] = useState('')
  const [ttsRate, setTtsRate] = useState(1)
  const [done, setDone] = useState(false)
  const [correctCount, setCorrectCount] = useState(0)
  const [xpEarned, setXpEarned] = useState(0)
  const [levelBefore, setLevelBefore] = useState('')
  const [levelAfter, setLevelAfter] = useState('')
  const [streak, setStreak] = useState(0)
  const [dueAfter, setDueAfter] = useState(0)
  const studyCategory = useAppStore((s) => s.studyCategory)
  const setStudyCategory = useAppStore((s) => s.setStudyCategory)
  const navigate = useAppStore((s) => s.navigate)
  const autoSpeak = useAppStore((s) => s.autoSpeak)
  const { focusMode, setFocusMode } = useStudyPrefs()
  // First card of the tab session teaches the keys; the rest stay clean.
  // `dismissHints` fires on the first primary action of each card flow.
  const [showHints, dismissHints] = useFirstCardHints()
  const { pops, pop } = useXpPops()
  const { v, t, reduce } = useMotionSafe()
  const primaryRef = useRef<HTMLButtonElement>(null)
  const lastSpokenWordIdRef = useRef<string | null>(null)
  // In-flight review writes. Awaited before reading end-of-session stats and
  // before fetching the next deck batch, so neither can race the server.
  const pendingSubmits = useRef<Promise<unknown>[]>([])

  const studyCategoryRef = useRef(studyCategory)
  useEffect(() => {
    studyCategoryRef.current = studyCategory
  }, [studyCategory])

  /**
   * A deck-study pass should cover as much of the deck as the API will return
   * in one batch (100 due + 100 new). The old 50+10 window meant a 1,300-word
   * deck only ever drilled the same 60 words on every endless pass.
   */
  const fetchDeckQueue = useCallback(async () => {
    const [due, fresh] = await Promise.all([
      api.getReviewableCards(deckId, 100),
      api.getNewCards(deckId, 100),
    ])
    const base = [...due, ...fresh]
    // A deck whose cards are all scheduled for tomorrow has no due/new rows.
    // Endless deck study must still be available, so top up with any words in
    // the deck (shuffled by the server).
    if (base.length < 20) {
      const extra = await api.getPracticeWords(deckId, 100)
      const seen = new Set(base.map((c) => c.word.id))
      for (const w of extra) {
        if (!seen.has(w.id)) base.push({ word: w, srs: null })
      }
    }
    return base
  }, [deckId])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [list, settings, stats] = mode === 'deck'
        ? await Promise.all([
            fetchDeckQueue(),
            api.getSettings(),
            api.getDashboardStats(),
          ])
        : await Promise.all([
            api.getNewCards(null, 10, studyCategoryRef.current?.id),
            api.getSettings(),
            api.getDashboardStats(),
          ])
      setCards(list)
      setTtsVoice(settings.ttsVoice)
      setTtsRate(settings.ttsRate)
      setLevelBefore(stats.level.name)
      setStreak(stats.streak)
      // Category scope is stored separately from deckId: a saved position in
      // "past tense" must not drop the learner into a different queue.
      const categoryScope = mode === 'deck' ? null : studyCategoryRef.current?.id ?? null
      const resumeDeckId = mode === 'deck' ? deckId : null
      // Server-derived queue: graded cards are already gone, so resume at the
      // front rather than at a stale absolute index.
      const start = 0
      setIdx(start)
      setLoadFailed(false)
      setStage('recall')
      setDone(false)
      setSpelling('')
      setAttempts(0)
      setHintLevel(0)
      setCorrectCount(0)
      setXpEarned(0)
      if (list.length) {
        saveResume({
          view: mode,
          label: deckName ?? (mode === 'deck' ? 'Whole library' : 'New words'),
          detail: `${list.length - start} to go`,
          deckId: resumeDeckId,
          scope: categoryScope,
          scopeName: categoryScope ? (studyCategoryRef.current?.name ?? null) : null,
          index: 0,
          total: list.length,
        })
      } else {
        clearResume(mode)
      }
    } catch {
      setLoadFailed(true)
      setCards([])
    } finally {
      setLoading(false)
    }
  }, [mode, deckId, deckName, fetchDeckQueue])

  useEffect(() => {
    const id = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(id)
  }, [load])

  // Category scope changes must refresh the *learn* queue. Deck mode ignores the
  // category, so only the global learn queue reacts to a filter change.
  const lastScopeRef = useRef<string | null>(null)
  useEffect(() => {
    if (mode === 'deck') return
    const key = studyCategory?.id ?? '__all__'
    if (lastScopeRef.current === null) {
      lastScopeRef.current = key
      return
    }
    if (lastScopeRef.current === key) return
    lastScopeRef.current = key
    void load()
  }, [studyCategory, mode, load])

  const current = cards[idx]

  // Auto-pronounce word when card opens if autoSpeak is enabled
  useEffect(() => {
    if (!autoSpeak || !current || stage !== 'recall' || loading) return
    if (lastSpokenWordIdRef.current === current.word.id) return
    lastSpokenWordIdRef.current = current.word.id
    const id = window.setTimeout(() => {
      speak(current.word.word, { voice: ttsVoice, rate: ttsRate })
    }, 200)
    return () => window.clearTimeout(id)
  }, [autoSpeak, current, stage, loading, ttsVoice, ttsRate])

  const revealMeaning = useCallback(() => {
    if (!current) return
    playSound('tap')
    buzz('light')
    dismissHints()
    setStage('meaning')
    if (!speak(current.word.word, { voice: ttsVoice, rate: ttsRate })) {
      toast.error('Pronunciation is unavailable in this browser.')
    }
  }, [current, ttsRate, ttsVoice, dismissHints])

  const startSpelling = useCallback(() => {
    if (!current) return
    playSound('tap')
    buzz('light')
    dismissHints()
    setStage('spell')
    setSpelling('')
    setAttempts(0)
    setHintLevel(0)
  }, [current, dismissHints])

  const finishCard = useCallback(
    async (grade: Grade) => {
      if (!current) return
      const correct = grade >= 3
      setWasCorrect(correct)
      setStage('result')
      const gained = GRADE_XP[grade]
      setXpEarned((x) => x + gained)
      if (correct) setCorrectCount((c) => c + 1)
      if (correct) {
        playSound('correct')
        buzz('success')
      } else {
        playSound('wrong')
        buzz('error')
      }
      popXpFromElement(gained, primaryRef.current, pop)
      // The displayed XP and the persisted grade now come from the same value.
      pendingSubmits.current.push(
        api.submitReview(current.word.id, grade, mode).catch(() => {})
      )
    },
    [current, pop, mode]
  )

  const submitSpelling = useCallback(() => {
    if (!current || !spelling.trim() || stage !== 'spell') return
    const correct = spelling.trim().toLowerCase() === current.word.word.toLowerCase()
    if (!correct && attempts === 0) {
      setAttempts(1)
      setShakeKey((k) => k + 1)
      playSound('wrong')
      buzz('error')
      return
    }
    // A first-try success is "Good" (not "Easy"), and a success after a miss
    // is "Hard". Learn used to submit Easy for every correct answer, inflating
    // intervals/ease and reaching the SRS overflow far too quickly.
    const grade: Grade = correct ? (attempts === 0 ? 4 : 3) : 0
    void finishCard(grade)
  }, [attempts, current, finishCard, spelling, stage])

  const next = useCallback(async () => {
    const last = idx + 1 >= cards.length
    if (last) {
      // Let every answer reach the server first: the stats we read next (and
      // the next deck batch) must include the reviews just graded.
      await Promise.allSettled(pendingSubmits.current.splice(0))
      // Deck mode is endless: at the end of a pass, fetch the deck's next
      // reviewable/new batch so the whole deck actually gets studied (the old
      // behaviour reshuffled the same batch forever). When the queue is empty
      // or unchanged, reshuffle the current cards. Accumulated xp/correct/streak
      // are kept. Regular Learn still ends a session on the last card.
      if (mode === 'deck' && cards.length > 0) {
        let nextCards = cards
        try {
          const fresh = await fetchDeckQueue()
          const currentIds = new Set(cards.map((c) => c.word.id))
          const hasNew = fresh.some((c) => !currentIds.has(c.word.id))
          if (fresh.length && hasNew) nextCards = fresh
        } catch {
          /* offline: reshuffle what we already have */
        }
        if (nextCards === cards) {
          nextCards = [...cards]
          for (let i = nextCards.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            ;[nextCards[i], nextCards[j]] = [nextCards[j], nextCards[i]]
          }
        }
        setCards(nextCards)
        setIdx(0)
        setStage('recall')
        setSpelling('')
        setAttempts(0)
        setHintLevel(0)
        setWasCorrect(false)
        try {
          const stats = await api.getDashboardStats()
          setLevelAfter(stats.level.name)
          setStreak(stats.streak)
          setDueAfter(stats.dueCount)
        } catch { /* offline */ }
        // A fresh batch makes the old position meaningless — anchor the resume
        // slot to card 1 of the new pass.
        saveResume({
          view: mode,
          label: deckName ?? 'Whole library',
          detail: `${nextCards.length} to go`,
          deckId,
          scope: null,
          index: 0,
          total: nextCards.length,
        })
        return
      }
      try {
        const stats = await api.getDashboardStats()
        setLevelAfter(stats.level.name)
        setStreak(stats.streak)
        setDueAfter(stats.dueCount)
      } catch {
        /* offline */
      }
      clearResume(mode)
      setDone(true)
      return
    }
    const nextIdx = idx + 1
    setIdx(nextIdx)
    setStage('recall')
    setSpelling('')
    setAttempts(0)
    setHintLevel(0)
    setWasCorrect(false)
    saveResume({
      view: mode,
      label: deckName ?? (mode === 'deck' ? 'Whole library' : 'New words'),
      detail: `${cards.length - nextIdx} to go`,
      deckId: mode === 'deck' ? deckId : null,
      scope: mode === 'deck' ? null : (studyCategoryRef.current?.id ?? null),
      scopeName: mode === 'deck' ? null : (studyCategoryRef.current?.name ?? null),
      index: 0,
      total: cards.length,
    })
  }, [cards, idx, mode, deckName, deckId, fetchDeckQueue])

  // Keyboard navigation & study shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = isTypingTarget(e.target)
      // Let a focused button/link handle Space/Enter itself.
      if (isActivationTarget(e.target) && (e.key === ' ' || e.key === 'Enter')) return

      // In typing mode (spelling step), support modifier shortcuts:
      if (typing && stage === 'spell') {
        const isReplay = (e.altKey && e.key.toLowerCase() === 'r') || (e.ctrlKey && e.code === 'Space')
        if (isReplay) {
          e.preventDefault()
          if (current) speak(current.word.word, { voice: ttsVoice, rate: ttsRate })
          return
        }

        const isHint = (e.altKey && e.key.toLowerCase() === 'h') || (e.ctrlKey && e.key.toLowerCase() === 'h')
        if (isHint) {
          e.preventDefault()
          if (hintLevel === 0) {
            // Reveal the first letter / length without burning the retry.
            setHintLevel(1)
            playSound('tap')
          } else {
            // Second request explicitly gives up and shows the answer.
            void finishCard(0)
          }
          return
        }

        return
      }

      if (typing) return

      if (e.metaKey || e.ctrlKey || e.altKey) return

      // F: focus mode. Learn and Review each own this key via their
      // shared keydown listeners; nothing else claims it.
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault()
        const next = !useAppStore.getState().focusMode
        useAppStore.getState().setFocusMode(next)
        return
      }

      // Stage recall
      if (stage === 'recall') {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          revealMeaning()
          return
        }
        if (e.key.toLowerCase() === 'r' || e.key.toLowerCase() === 'p') {
          e.preventDefault()
          if (current) speak(current.word.word, { voice: ttsVoice, rate: ttsRate })
          return
        }
      }

      // Stage meaning
      if (stage === 'meaning') {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          startSpelling()
          return
        }
        if (e.key.toLowerCase() === 'r' || e.key.toLowerCase() === 'p') {
          e.preventDefault()
          if (current) speak(current.word.word, { voice: ttsVoice, rate: ttsRate })
          return
        }
      }

      // Stage result
      if (stage === 'result') {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          void next()
          return
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hintLevel, cards.length, current, finishCard, idx, next, revealMeaning, startSpelling, stage, ttsRate, ttsVoice])

  const levelUp = useMemo(() => !!levelAfter && levelBefore !== levelAfter, [levelAfter, levelBefore])

  if (loading) {
    return (
      <div className={studyColClassName()}>
        <SessionSkeleton />
      </div>
    )
  }

  if (done) {
    return (
      <div className={studyColClassName("space-y-4")}>
        <SessionComplete
          title={mode === 'deck' ? `${deckName ?? 'Deck'} session done` : 'New words locked in'}
          correct={correctCount}
          total={cards.length}
          xp={xpEarned}
          streak={streak}
          levelUp={levelUp}
          onAgain={() => {
            playSound('tap')
            void load()
          }}
          onDone={() => navigate('today')}
        />
        {dueAfter > 0 ? (
          <NextStep
            title="Review is waiting"
            hint={`${dueAfter} card${dueAfter === 1 ? '' : 's'} are due now — clearing them is what makes today\u2019s words stick.`}
            actionLabel={`Review ${dueAfter}`}
            onAction={() => navigate('review')}
          />
        ) : (
          <NextStep
            title="Now hear what you just learned"
            hint="Dictation replays today’s words by ear — the fastest way to make them stick."
            actionLabel="Start dictation"
            onAction={() => navigate('dictation')}
          />
        )}
      </div>
    )
  }

  if (!cards.length) {
    if (loadFailed) {
      return (
        <div className={studyColClassName("space-y-6")}>
          <EmptyState
            title="Couldn't load this session"
            hint="Check your connection, then try again."
            actionLabel="Retry"
            onAction={() => void load()}
          />
        </div>
      )
    }
    return (
      <div className={studyColClassName("space-y-6")}>
        {mode !== 'deck' ? <StudyScopeBanner /> : null}
        <PageHeader
          eyebrow={mode === 'deck' ? 'Deck' : 'Learn'}
          icon={Keyboard}
          title={mode === 'deck' ? `No cards due in ${deckName ?? 'this deck'}` : studyCategory ? `No new words in “${studyCategory.name}”` : 'No new words right now'}
          description={
            mode === 'deck'
              ? 'Nothing is due and there are no new words in this deck yet. Add words to it, or come back once reviews come due.'
              : studyCategory
                ? `All words in the "${studyCategory.name}" category have already been introduced, or none have been assigned to it yet.`
                : 'Every word in your library has already been introduced.'
          }
        />
        <EmptyState
          icon={Volume2}
          title={studyCategory && mode !== 'deck' ? 'Try another category or all words' : 'Add words to keep going'}
          hint={
            studyCategory && mode !== 'deck'
              ? 'You can clear the category filter to learn words across all decks, or pick another category.'
              : 'Import a list, create a deck, or review what you already have so it never fades.'
          }
          actionLabel={studyCategory && mode !== 'deck' ? 'Learn all categories' : 'Open library'}
          onAction={() => {
            if (studyCategory && mode !== 'deck') setStudyCategory(null)
            else navigate('library')
          }}
          secondary={
            studyCategory && mode !== 'deck' ? (
              <Button variant="ghost" size="sm" onClick={() => navigate('library', { libraryTab: 'decks' })}>
                Manage categories
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => navigate('review')}>
                Review instead
              </Button>
            )
          }
        />
      </div>
    )
  }

  const stepIndex = STEPS.findIndex((s) => s.id === stage)
  const progressPct = ((idx + (stage === 'result' ? 1 : 0)) / cards.length) * 100

  return (
    <div className={studyColClassName()}>
      <XpPopLayer pops={pops} />
      {mode !== 'deck' ? <StudyScopeBanner /> : null}
      {focusMode ? (
        <div className="mb-4 flex justify-center">
          <button
            type="button"
            onClick={() => setFocusMode(false)}
            className="rounded-full border border-border/70 bg-card/80 px-3.5 py-1 text-xs font-medium text-muted-foreground backdrop-blur transition-colors hover:text-foreground cursor-pointer"
          >
            Focus · Esc to exit
          </button>
        </div>
      ) : null}

      <div className="mb-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="label text-primary">{mode === 'deck' ? `Deck · ${deckName ?? 'Whole library'}` : 'Learn'}</h1>
          <div className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
            <span className="num">
              {idx + 1} / {cards.length}
            </span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{STEPS[Math.max(0, stepIndex)].label}</span>
          </div>
        </div>
        <ol className="flex shrink-0 items-center gap-1.5" aria-label="Session steps">
          {STEPS.map((s, i) => (
            <li key={s.id} className="flex items-center gap-1.5">
              <span
                className={cn(
                  'h-1.5 rounded-full transition-all duration-200',
                  i === stepIndex ? 'w-6 bg-primary' : i < stepIndex ? 'w-1.5 bg-primary/50' : 'w-1.5 bg-muted'
                )}
              />
            </li>
          ))}
        </ol>
      </div>

      <div className="mb-5 h-2.5 overflow-hidden rounded-full surface-inset shadow-neu-inset-sm border border-border/50 p-0.5" role="progressbar" aria-label="Session progress" aria-valuenow={Math.round(progressPct)} aria-valuemin={0} aria-valuemax={100}>
        <motion.div
          className="h-full rounded-full bg-primary shadow-neu-primary"
          animate={{ width: `${progressPct}%` }}
          transition={t({ duration: 0.3, ease: [0.16, 1, 0.3, 1] })}
        />
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={current.word.id}
          initial={gradeEnter(4, reduce).initial}
          animate={gradeEnter(4, reduce).animate}
          exit={gradeExit(stage === 'result' ? (wasCorrect ? 5 : 0) : 4, reduce).exit}
          transition={t()}
          drag="x"
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.5}
          onDragEnd={(_, info) => {
            if (info.offset.x < -90) {
              if (stage === 'recall') revealMeaning()
              else if (stage === 'meaning') startSpelling()
              else if (stage === 'result') void next()
            }
          }}
          className="touch-pan-y"
        >
          <WordCard
            word={current.word}
            ttsVoice={ttsVoice}
            ttsRate={ttsRate}
            showDefinition={stage !== 'recall' && stage !== 'spell'}
            hideWord={stage === 'spell'}
            onReveal={revealMeaning}
            // Single TTS owner: Learn's own stage-aware effect above speaks
            // the word on recall. Without this, WordCard's store-driven
            // auto-speak fires a second timer for the same word and cancels
            // the first mid-utterance (audible stutter on every card).
            autoSpeak={false}
          />
        </motion.div>
      </AnimatePresence>

      <AnimatePresence mode="wait" initial={false}>
        {stage === 'recall' ? (
          <motion.div key="recall" variants={v(stagger(0.04))} initial="hidden" animate="show" exit="exit" className="mt-4">
            <motion.div variants={v(listItem)} transition={t()} className="surface p-5 text-center sm:p-6">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md bg-primary-soft text-primary" aria-hidden="true">
                <Keyboard className="h-4 w-4" />
              </div>
              <h2 className="mt-3 text-sm font-semibold">Say the meaning in your head first</h2>
              <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted-foreground">
                Trying to retrieve it — even when you are unsure — is what builds the memory.
              </p>
              <Button ref={primaryRef} size="lg" onClick={revealMeaning} data-testid="learn-reveal" className="mt-5 w-full sm:w-auto sm:px-10 cursor-pointer">
                Reveal meaning & listen
                <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
              {showHints ? (
                <p className="mt-3 text-sm text-muted-foreground">
                  Press Space to reveal meaning · swipe left
                </p>
              ) : null}
            </motion.div>
          </motion.div>
        ) : null}

        {stage === 'meaning' ? (
          <motion.div key="meaning" variants={v(stagger(0.04))} initial="hidden" animate="show" exit="exit" className="mt-4">
            <motion.div variants={v(listItem)} transition={t()} className="surface p-5 text-center sm:p-6">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md bg-primary-soft text-primary" aria-hidden="true">
                <Volume2 className="h-4 w-4" />
              </div>
              <h2 className="mt-3 text-sm font-semibold">Study the meaning & pronunciation</h2>
              <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted-foreground">
                Review the definition, examples, and Amharic translation above before testing your spelling.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <Button
                  variant="outline"
                  size="lg"
                  onClick={() => {
                    playSound('tap')
                    speak(current.word.word, { voice: ttsVoice, rate: ttsRate })
                  }}
                  className="cursor-pointer"
                >
                  <Volume2 className="h-4 w-4 mr-1.5" />
                  Hear again
                  <kbd className="ml-2 hidden rounded-md border border-white/60 dark:border-white/10 bg-card px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground shadow-neu-sm sm:inline">
                    R
                  </kbd>
                </Button>
                <Button
                  ref={primaryRef}
                  size="lg"
                  onClick={startSpelling}
                  data-testid="learn-start-spelling"
                  className="cursor-pointer sm:px-8"
                >
                  Start spelling
                  <ArrowRight className="h-4 w-4 ml-1.5" />
                </Button>
              </div>
              {showHints ? (
                <p className="mt-3 text-sm text-muted-foreground">
                  Press Space or Enter to open typing · swipe left
                </p>
              ) : null}
            </motion.div>
          </motion.div>
        ) : null}

        {stage === 'spell' ? (
          <motion.div key="spell" variants={v(stagger(0.04))} initial="hidden" animate="show" exit="exit" className="mt-4">
            <motion.div variants={v(listItem)} transition={t()} className="surface p-5 sm:p-6">
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">Listen and spell it</h2>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (!speak(current.word.word, { voice: ttsVoice, rate: ttsRate })) {
                      toast.error('Pronunciation is unavailable in this browser.')
                    }
                  }}
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  Play
                </Button>
              </div>
              <div key={shakeKey} className={cn(attempts > 0 && 'shake')}>
                <SpellingInput
                  value={spelling}
                  onChange={setSpelling}
                  target={current.word.word}
                  autoFocus
                  onSubmit={submitSpelling}
                  guided={hintLevel >= 1}
                  placeholder="Type the word you hear…"
                  size="xl"
                />
              </div>
              {attempts > 0 ? (
                <p
                  role="status"
                  aria-live="polite"
                  className="surface mt-4 rounded-2xl border border-warning/30 bg-warning-soft/50 p-3.5 text-center text-sm font-semibold text-warning shadow-neu-sm"
                >
                  Try again — check the spelling. One more attempt.
                </p>
              ) : null}
              <Button ref={primaryRef} onClick={submitSpelling} disabled={!spelling.trim()} data-testid="learn-check" className="mt-4 w-full">
                Check answer
                <ArrowRight className="h-4 w-4" />
              </Button>
              {attempts > 0 ? (
                <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => void finishCard(0)}>
                  Show me the answer
                </Button>
              ) : null}
            </motion.div>
          </motion.div>
        ) : null}

        {stage === 'result' ? (
          <motion.div key="result" variants={v(stagger(0.04))} initial="hidden" animate="show" exit="exit" className="mt-4">
            <motion.div variants={v(listItem)} transition={t()} className="surface p-5 sm:p-6">
              <div className="flex flex-col items-center text-center">
                <Checkmark size={48} tone={wasCorrect ? 'success' : 'error'} />
                <div className="mt-4 text-base font-semibold">
                  {wasCorrect
                    ? `Correct — +${GRADE_XP[attempts === 0 ? 4 : 3]} XP`
                    : `Saved for another round — +${GRADE_XP[0]} XP`}
                </div>
                <p className="mt-1 max-w-sm text-sm leading-relaxed text-muted-foreground">
                  {wasCorrect
                    ? `You spelled “${current.word.word}” correctly.`
                    : `The correct spelling is “${current.word.word}”. It will come back sooner so you get another go.`}
                </p>
              </div>
              <Button ref={primaryRef} onClick={() => void next()} data-testid="learn-next" className="mt-5 w-full cursor-pointer shadow-sm">
                {idx + 1 >= cards.length
                    ? mode === 'deck'
                      ? 'Keep studying · reshuffle'
                      : 'Finish session'
                    : 'Next word'}
                <ArrowRight className="h-4 w-4 ml-1" />
              </Button>
              <p className="mt-3 text-center text-xs text-muted-foreground">Press Enter or Space to continue</p>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Laptop Keyboard HUD Bar */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 surface rounded-2xl border border-border/60 px-4 py-2.5 text-xs text-muted-foreground shadow-neu-sm">
        <div className="flex items-center gap-3.5 flex-wrap">
          <span className="flex items-center gap-1.5">
            <kbd className="rounded-md border border-white/60 dark:border-white/10 bg-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground shadow-neu-sm">
              {stage === 'spell' ? 'Enter' : 'Space / Enter'}
            </kbd>
            <span>
              {stage === 'recall'
                ? 'Reveal Meaning'
                : stage === 'meaning'
                ? 'Start Spelling'
                : stage === 'spell'
                ? 'Check answer'
                : 'Next Word'}
            </span>
          </span>
          {stage === 'recall' || stage === 'meaning' ? (
            <span className="flex items-center gap-1.5">
              <kbd className="rounded-md border border-white/60 dark:border-white/10 bg-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground shadow-neu-sm">
                R
              </kbd>
              <span>Hear again</span>
            </span>
          ) : stage === 'spell' ? (
            <>
              <span className="flex items-center gap-1.5">
                <kbd className="rounded-md border border-white/60 dark:border-white/10 bg-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground shadow-neu-sm">
                  Alt+R / ⌃Space
                </kbd>
                <span>Replay audio</span>
              </span>
              <span className="flex items-center gap-1.5">
                <kbd className="rounded-md border border-white/60 dark:border-white/10 bg-card px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground shadow-neu-sm">
                  Alt+H
                </kbd>
                <span>Hint / Skip</span>
              </span>
            </>
          ) : null}
        </div>
        <span className="text-[11px] font-medium text-muted-foreground">
          Step {stage === 'recall' ? '1: Recall' : stage === 'meaning' ? '2: Meaning' : stage === 'spell' ? '3: Spell' : '4: Result'}
        </span>
      </div>
    </div>
  )
}
