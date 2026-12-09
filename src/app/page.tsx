'use client'

import { useEffect, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useTheme } from 'next-themes'
import { AnimatePresence, motion } from 'framer-motion'
import { AppSidebar, MobileTabs, MobileTopBar, ShellOverlays } from '@/components/app-shell'
import { LaptopTopNav } from '@/components/layout/laptop-top-nav'
import { TodayView } from '@/features/today/components/today'
import { LearnView } from '@/features/learn/components/learn'
import { ReviewView } from '@/features/review/components/review'
import { SessionSkeleton } from '@/components/feedback/session-skeleton'
import { ErrorBoundary } from '@/components/error-boundary'
import { useAppStore, VIEW_TITLES, syncAccentHue, syncStudyPrefs } from '@/lib/store'
import { useRouteSync } from '@/lib/router'
import { fadeUp, useMotionSafe } from '@/lib/motion'
import { api } from '@/lib/api'

// Today / Learn / Review stay eager: they are the first paint and the two
// hottest session paths. Everything else splits off — previously the first
// paint downloaded and parsed recharts, dnd-kit, canvas-confetti, the whole
// coach lab and the dictation engine even for a user who only opens Today.
const DictationView = dynamic(
  () => import('@/features/dictation/components/dictation').then((m) => m.DictationView),
  // The component takes a deckId prop; dynamic() forwards props through.
  { loading: () => <SessionSkeleton /> },
)
const LibraryViews = dynamic(
  () => import('@/features/library/components/library').then((m) => ({
    default: ({ view }: { view: string }) =>
      view === 'library-deck' ? <m.DeckDetailView /> : <m.LibraryView />,
  })),
  { loading: () => <SessionSkeleton /> },
)
const DeckView = dynamic(
  () => import('@/features/deck/components/deck').then((m) => m.DeckView),
  { loading: () => <SessionSkeleton /> },
)
const ProgressView = dynamic(
  () => import('@/features/progress/components/progress').then((m) => m.ProgressView),
  { loading: () => <SessionSkeleton /> },
)
const CoachView = dynamic(
  () => import('@/features/coach/components/coach').then((m) => m.CoachView),
  { loading: () => <SessionSkeleton /> },
)

function ViewContainer({ view }: { view: string }) {
  const dictationDeckId = useAppStore((s) => s.dictationDeckId)
  switch (view) {
    case 'learn':
      return <LearnView />
    case 'review':
      return <ReviewView />
    case 'dictation':
      return <DictationView deckId={dictationDeckId} />
    case 'library':
    case 'library-deck':
      return <LibraryViews view={view} />
    case 'deck':
      return <DeckView />
    case 'progress':
      return <ProgressView />
    case 'coach':
      return <CoachView />
    case 'today':
    default:
      return <TodayView />
  }
}

export default function Home() {
  const view = useAppStore((s) => s.view)
  const deckId = useAppStore((s) => s.deckId)
  const { v, t } = useMotionSafe()
  const { setTheme } = useTheme()
  const mainRef = useRef<HTMLElement>(null)
  const firstView = useRef(true)

  useRouteSync()

  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [view, deckId])

  useEffect(() => {
    // A view swap replaces the whole <main> subtree. Without moving focus,
    // keyboard and screen-reader users keep operating the nav button they just
    // activated while the content behind it has changed.
    if (firstView.current) { firstView.current = false; return }
    mainRef.current?.focus({ preventScroll: true })
  }, [view])

  useEffect(() => {
    document.title = `${VIEW_TITLES[view]} · LexiLearn`
  }, [view])

  useEffect(() => {
    syncAccentHue()
    syncStudyPrefs()
    api.getSettings().then((s) => {
      if (!s) return
      const st = useAppStore.getState()
      if (typeof s.autoSpeak === 'boolean') st.setAutoSpeak(s.autoSpeak)
      if (typeof s.ttsVoice === 'string') st.setTtsVoice(s.ttsVoice)
      if (typeof s.ttsRate === 'number') st.setTtsRate(s.ttsRate)
      // Server wins over the localStorage guess applied by syncStudyPrefs.
      if (s.studyText === 'large' || s.studyText === 'largest' || s.studyText === 'comfortable') {
        st.setStudyText(s.studyText)
      }
      // Apply the server theme only on a device that has never chosen one;
      // otherwise next-themes' local preference should win.
      const localTheme = (() => { try { return localStorage.getItem('theme') } catch { return null } })()
      if (!localTheme && (s.theme === 'light' || s.theme === 'dark' || s.theme === 'system')) {
        setTheme(s.theme)
      }
    }).catch(() => {})
  }, [setTheme])

  return (
    <div className="relative flex min-h-dvh">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:border focus:border-primary-line focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg"
      >
        Skip to content
      </a>
      <AppSidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileTopBar />
        <LaptopTopNav />
        <main ref={mainRef} id="main" tabIndex={-1} className="flex-1 pb-28 focus:outline-none md:pb-12">
          <span role="status" aria-live="polite" className="sr-only">{VIEW_TITLES[view]}</span>
          <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
            {/* sync, not wait: the old view must not hold the new one hostage
                for a full exit animation on every tab switch. */}
            <AnimatePresence mode="sync">
              <motion.div
                key={`${view}-${deckId ?? ''}`}
                variants={v(fadeUp)}
                initial="hidden"
                animate="show"
                exit="exit"
                transition={t()}
              >
                <ErrorBoundary key={`eb-${view}`}>
                  <ViewContainer view={view} />
                </ErrorBoundary>
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>
      <MobileTabs />
      <ShellOverlays />
    </div>
  )
}
