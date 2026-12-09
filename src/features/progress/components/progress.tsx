'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { motion } from 'framer-motion'
import {
  Activity, BellRing, Flame, Minus, Monitor, Moon, Plus, Save, Sparkles,
  Sun, Target, TrendingUp, Trash2, Trophy, Volume2, Zap,
} from 'lucide-react'
import { api, type Analytics, type DashboardStats, type Settings } from '@/lib/api'
import { ACCENT_THEMES, useAppStore } from '@/lib/store'
import { clearResume } from '@/lib/resume'
import { PageHeader, SectionHeader } from '@/components/layout/page-header'
import { SegmentedControl } from '@/components/layout/segmented-control'
import { NextStep } from '@/components/layout/next-step'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/feedback/empty-state'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { StatTile } from '@/components/ui/stat-tile'
import { ContributionCalendar } from '@/features/progress/components/contribution-calendar'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { useTheme } from 'next-themes'
import { getEnglishVoices, isSpeechSupported, speak } from '@/lib/tts'
import {
  isHapticsEnabled, isSoundEnabled, playSound, setHapticsEnabled, setSoundEnabled,
} from '@/lib/feel'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { isTypingTarget } from '@/hooks/use-shortcuts'
import { listItem, stagger, useMotionSafe } from '@/lib/motion'
import { AiProviderSettingsForm } from '@/features/coach/components/ai-provider-settings'

const GRADE_LABELS: Record<number, string> = { 0: 'Again', 3: 'Hard', 4: 'Good', 5: 'Easy' }

// recharts splits into its own chunk (see charts.tsx) — the chart areas show
// skeletons until it arrives, so Progress paints without waiting for d3.
const WeeklyChart = dynamic(
  () => import('@/features/progress/components/charts').then((m) => m.WeeklyChart),
  { loading: () => <Skeleton className="h-full w-full rounded-lg" /> },
)
const StatusPie = dynamic(
  () => import('@/features/progress/components/charts').then((m) => m.StatusPie),
  { loading: () => <Skeleton className="h-full w-full rounded-full" /> },
)
const PIE_TOKENS = ['var(--chart-2)', 'var(--chart-1)', 'var(--chart-3)', 'var(--chart-5)']
const GRADE_TOKENS = ['var(--chart-4)', 'var(--chart-3)', 'var(--chart-2)', 'var(--chart-1)']

export function ProgressView() {
  const progressTab = useAppStore((s) => s.progressTab)
  const setProgressTab = useAppStore((s) => s.setProgressTab)
  const { v, t } = useMotionSafe()

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <motion.div variants={v(stagger(0.04))} initial="hidden" animate="show" className="space-y-6">
        <motion.div variants={v(listItem)} transition={t()}>
          <PageHeader
            eyebrow="Progress"
            icon={TrendingUp}
            title="What your memory has been doing"
            description="Numbers you can trust, because they come from your own reviews on this device."
          />
        </motion.div>
        <motion.div variants={v(listItem)} transition={t()}>
          <SegmentedControl
            ariaLabel="Progress sections"
            value={progressTab}
            onChange={setProgressTab}
            options={[
              { value: 'overview', label: 'Overview', icon: Activity },
              { value: 'settings', label: 'Settings', icon: BellRing },
            ]}
          />
        </motion.div>
        {progressTab === 'overview' ? <OverviewPanel /> : <SettingsPanel />}
      </motion.div>
    </div>
  )
}

function OverviewPanel() {
  const [data, setData] = useState<Analytics | null>(null)
  const [dash, setDash] = useState<DashboardStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [showAllLogs, setShowAllLogs] = useState(false)
  const [visibleLogCount, setVisibleLogCount] = useState(25)
  const navigate = useAppStore((s) => s.navigate)
  const { t } = useMotionSafe()

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const [analytics, stats] = await Promise.all([api.getAnalytics(), api.getDashboardStats()])
        if (live) {
          setData(analytics)
          setDash(stats)
        }
      } catch {
        if (live) setLoadFailed(true)
      } finally {
        if (live) setLoading(false)
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const pieData = useMemo(
    () =>
      data
        ? [
            { name: 'Mastered', value: data.masteredCount },
            { name: 'Reviewing', value: data.reviewingCount },
            { name: 'Learning', value: data.learningCount },
            { name: 'New', value: data.newCount },
          ].filter((d) => d.value > 0)
        : [],
    [data]
  )

  const weekly = useMemo(
    () =>
      data
        ? data.weeklyActivity.map((w) => ({
            day: new Date(w.date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short' }),
            correct: w.correct,
            incorrect: Math.max(0, w.count - w.correct),
          }))
        : [],
    [data]
  )

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-lg" />
          ))}
        </div>
        <Skeleton className="h-72 rounded-lg" />
      </div>
    )
  }

  if (!data || loadFailed) {
    return (
      <EmptyState
        icon={TrendingUp}
        title="Couldn't load your progress"
        hint="Check your connection, then try again."
        actionLabel="Retry"
        onAction={() => {
          setLoading(true)
          setLoadFailed(false)
          window.location.reload()
        }}
      />
    )
  }

  const masteredPct = data.totalWords ? Math.round((data.masteredCount / data.totalWords) * 100) : 0
  const gradeMax = Math.max(1, ...data.gradeDistribution.map((g) => g.count))
  // Server returns up to 100 recent logs. The expanded list mounts in 25-row
  // steps instead of all 100 in one commit — 100 rows of badges and hover
  // handlers in a single commit drops frames on low-end devices.
  const logs = showAllLogs
    ? data.recentLogs.slice(0, visibleLogCount)
    : data.recentLogs.slice(0, 8)
  const hasMoreLogs = showAllLogs && visibleLogCount < data.recentLogs.length
  const forecast = dash?.nextReviewForecast ?? []
  const forecastMax = Math.max(1, ...forecast.map((d) => d.count))

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile icon={Flame} label="Current streak" value={data.streak} suffix="d" tone="streak" hint={`Best ever ${data.longestStreak} days`} />
        <StatTile icon={Target} label="Accuracy" value={data.accuracy} suffix="%" tone="success" hint={`${data.totalCorrect} of ${data.totalReviews} correct`} />
        <StatTile icon={Trophy} label="Mastered" value={data.masteredCount} hint={`${masteredPct}% of ${data.totalWords} words`} />
        <StatTile icon={Zap} label="Total XP" value={data.totalXp} tone="primary" hint={`${data.totalReviews} reviews logged`} />
      </div>

      {data.totalReviews === 0 ? (
        <NextStep
          title="Nothing to chart yet"
          hint="One session is enough to start seeing patterns here."
          actionLabel="Learn 5 words"
          onAction={() => navigate('learn')}
        />
      ) : null}

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="This week" description="Correct answers versus misses, per day." />
        <div className="mt-4 h-56 w-full">
          <WeeklyChart data={weekly} />
        </div>
      </div>

      {forecast.some((d) => d.count > 0) ? (
        <div className="surface rounded-3xl p-6 border-none">
          <SectionHeader title="Next 7 days" description="Cards coming due, day by day." />
          <ul className="mt-4 grid grid-cols-7 gap-2">
            {forecast.map((d) => (
              <li key={d.date} className="flex flex-col items-center gap-1.5 rounded-2xl surface-inset p-2.5 border-none">
                <span className="label text-muted-foreground">
                  {new Date(d.date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short' })}
                </span>
                <span className="text-sm font-semibold num">{d.count}</span>
                <span className="h-1.5 w-full overflow-hidden rounded-full surface-inset shadow-neu-inset-sm p-0.2">
                  <span
                    className="block h-full rounded-full bg-primary"
                    style={{ width: `${Math.round((d.count / forecastMax) * 100)}%` }}
                  />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="surface rounded-3xl p-6 border-none">
          <SectionHeader title="Word status" description="Where your vocabulary currently sits." />
          {pieData.length ? (
            <div className="mt-2 flex flex-col items-center gap-4 sm:flex-row">
              {/* Decorative: the legend list below conveys the same data (W8). */}
              <div className="h-44 w-44 shrink-0" aria-hidden="true">
                <StatusPie data={pieData} tokens={PIE_TOKENS} />
              </div>
              <ul className="w-full space-y-2">
                {pieData.map((slice, i) => (
                  <li key={slice.name} className="flex items-center gap-2 text-sm">
                    <span className="h-3 w-3 shrink-0 rounded-full shadow-neu-sm" style={{ background: PIE_TOKENS[i % PIE_TOKENS.length] }} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{slice.name}</span>
                    <span className="font-semibold num">{slice.value}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">Nothing to show yet.</p>
          )}
        </div>

        <div className="surface rounded-3xl p-6 border-none">
          <SectionHeader title="How you grade" description="Again through Easy, across all reviews." />
          {data.gradeDistribution.some((g) => g.count > 0) ? (
            <ul className="mt-4 space-y-3">
              {data.gradeDistribution.map((grade, i) => (
                <li key={grade.grade}>
                  <div className="mb-1.5 flex justify-between text-xs">
                    <span className="font-medium">{GRADE_LABELS[grade.grade] ?? `Grade ${grade.grade}`}</span>
                    <span className="text-muted-foreground num">{grade.count}</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full surface-inset shadow-neu-inset-sm p-0.2">
                    <motion.div
                      className="h-full rounded-full"
                      style={{ background: GRADE_TOKENS[i % GRADE_TOKENS.length] }}
                      initial={{ width: 0 }}
                      animate={{ width: `${(grade.count / gradeMax) * 100}%` }}
                      transition={t({ duration: 0.5, ease: [0.16, 1, 0.3, 1] })}
                    />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">Grade a few reviews and this fills in.</p>
          )}
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Consistency" description="Every square is a day you showed up." />
        <div className="mt-4">
          <ContributionCalendar data={data.heatmap} currentStreak={data.streak} longestStreak={data.longestStreak} />
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Per deck" description="How each deck is progressing." />
        <div
          className="mt-4 overflow-x-auto"
          tabIndex={0}
          role="region"
          aria-label="Per-deck progress table"
        >
          <table className="w-full text-sm">
            <caption className="sr-only">Per-deck progress</caption>
            <thead>
              <tr className="border-b border-border/60 text-left">
                <th scope="col" className="label py-2 pr-4 text-muted-foreground">Deck</th>
                <th scope="col" className="label px-2 py-2 text-right text-muted-foreground">Direct words</th>
                <th scope="col" className="label px-2 py-2 text-right text-muted-foreground">Mastered</th>
                <th scope="col" className="label px-2 py-2 text-right text-muted-foreground">Active</th>
                <th scope="col" className="label px-2 py-2 text-right text-muted-foreground">Accuracy</th>
              </tr>
            </thead>
            <tbody>
              {data.perDeck.map((deck) => (
                <tr key={deck.id} className="border-b border-border/40 last:border-0 hover:bg-muted/20 transition-colors">
                  <td className="py-3 pr-4 font-semibold">{deck.name}</td>
                  <td className="px-2 py-3 text-right num">{deck.total}</td>
                  <td className="px-2 py-3 text-right text-success font-semibold num">{deck.mastered}</td>
                  <td className="px-2 py-3 text-right text-warning font-semibold num">{deck.learning + deck.reviewing}</td>
                  <td className="px-2 py-3 text-right font-medium num">{deck.accuracy}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader
          title="Recent activity"
          description={showAllLogs ? `Latest ${logs.length} of ${data.recentLogs.length} reviews` : 'Your last few answers'}
          actions={
            data.recentLogs.length > 8 ? (
              <Button variant="ghost" size="sm" onClick={() => {
                setShowAllLogs((s) => !s)
                setVisibleLogCount(25)
              }}>
                {showAllLogs ? 'Show less' : 'Show more activity'}
              </Button>
            ) : null
          }
        />
        {data.recentLogs.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No reviews yet — your first session will show up here.
          </p>
        ) : (
          <ul className="mt-3 space-y-1">
            {logs.map((log) => (
              <li key={log.id} className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent/60">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn('h-1.5 w-1.5 shrink-0 rounded-full', log.isCorrect ? 'bg-success' : 'bg-destructive')}
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium">{log.word}</span>
                  <Badge variant="outline" className="shrink-0 capitalize">{log.mode}</Badge>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {GRADE_LABELS[log.grade] ?? log.grade}
                </span>
              </li>
            ))}
          </ul>
        )}
        {hasMoreLogs ? (
          <Button
            variant="ghost"
            size="sm"
            className="mt-2"
            onClick={() => setVisibleLogCount((n) => n + 25)}
          >
            Show more ({data.recentLogs.length - visibleLogCount} remaining)
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function SettingsPanel() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false)
  const [saved, setSaved] = useState<Settings | null>(null)
  // Focus mode applies instantly (local chrome state); text scale saves with
  // the rest of the form so it stays in sync with the server.
  const focusMode = useAppStore((s) => s.focusMode)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])

  // 'F' toggles focus mode from anywhere on the Progress/Settings view, same
  // as the study pages (Learn/Review). Don't toggle while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault()
        useAppStore.getState().setFocusMode(!useAppStore.getState().focusMode)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const [saving, setSaving] = useState(false)
  const [sound, setSound] = useState(() => isSoundEnabled())
  const [haptics, setHaptics] = useState(() => isHapticsEnabled())
  const [confirmText, setConfirmText] = useState('')
  const { theme, setTheme } = useTheme()
  const accentHue = useAppStore((s) => s.accentHue)
  const setAccentHue = useAppStore((s) => s.setAccentHue)

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const s = await api.getSettings()
        if (live) {
          setSettings(s)
          setSaved(s)
          setSettingsLoadFailed(false)
        }
      } catch {
        if (live) setSettingsLoadFailed(true)
      }
    })()
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const update = () => setVoices(getEnglishVoices())
    const id = window.setTimeout(update, 100)
    if ('speechSynthesis' in window) window.speechSynthesis.onvoiceschanged = update
    return () => {
      window.clearTimeout(id)
      if ('speechSynthesis' in window) window.speechSynthesis.onvoiceschanged = null
    }
  }, [])

  const dirty = useMemo(
    () => !!settings && !!saved && JSON.stringify(settings) !== JSON.stringify(saved),
    [saved, settings]
  )

  // Warn before a full-page reload/close while preferences are unsaved. (SPA
  // view switches still discard, but the sticky bar makes that recoverable.)
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const handleSave = useCallback(async () => {
    if (!settings) return
    setSaving(true)
    try {
      await api.updateSettings(settings)
      setSaved(settings)
      const s = useAppStore.getState()
      s.setAutoSpeak(settings.autoSpeak)
      // Keep the instantly-applied chrome state in sync with what we saved.
      s.setStudyText(settings.studyText)
      s.setTtsVoice(settings.ttsVoice)
      s.setTtsRate(settings.ttsRate)
      playSound('correct')
      toast.success('Preferences saved')
    } catch {
      toast.error('Could not save your preferences')
    } finally {
      setSaving(false)
    }
  }, [settings])

  if (!settings) {
    if (settingsLoadFailed) {
      return (
        <EmptyState
          icon={BellRing}
          title="Couldn't load your settings"
          hint="Check your connection, then try again."
          actionLabel="Retry"
          onAction={() => window.location.reload()}
        />
      )
    }
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-40 rounded-lg" />
        <Skeleton className="h-40 rounded-lg" />
        <Skeleton className="h-28 rounded-lg" />
      </div>
    )
  }

  return (
    <div className="space-y-4 pb-20">
      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Voice" description="Pronunciation is generated by your device. Nothing is sent anywhere." />
        <div className="mt-4 space-y-4">
          <div>
            <Label htmlFor="tts-voice">Voice</Label>
            <Select
              value={settings.ttsVoice || 'default'}
              onValueChange={(value) => setSettings({ ...settings, ttsVoice: value === 'default' ? '' : value })}
            >
              <SelectTrigger id="tts-voice" className="mt-1.5 w-full">
                <SelectValue placeholder="System default" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">System default</SelectItem>
                {voices.map((voice) => (
                  <SelectItem key={voice.name} value={voice.name}>
                    {voice.name} ({voice.lang})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {voices.length === 0 ? (
              <p className="mt-1.5 text-xs text-warning">
                No English voices found. Your system may need them installed — try Firefox.
              </p>
            ) : null}
          </div>

          <div>
            <Label htmlFor="tts-rate">Speech rate — {settings.ttsRate.toFixed(1)}×</Label>
            <div className="mt-3 flex items-center gap-3">
              <Button
                size="icon"
                variant="outline"
                aria-label="Slower"
                onClick={() => setSettings({ ...settings, ttsRate: Math.max(0.5, Number((settings.ttsRate - 0.1).toFixed(1))) })}
                className="rounded-xl shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed"
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Slider
                id="tts-rate"
                min={0.5}
                max={2}
                step={0.1}
                value={[settings.ttsRate]}
                onValueChange={([value]) => setSettings({ ...settings, ttsRate: Number(value.toFixed(1)) })}
                className="flex-1"
                aria-label="Speech rate"
              />
              <Button
                size="icon"
                variant="outline"
                aria-label="Faster"
                onClick={() => setSettings({ ...settings, ttsRate: Math.min(2, Number((settings.ttsRate + 0.1).toFixed(1))) })}
                className="rounded-xl shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed"
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Auto-pronounce words toggle */}
          <div className="flex items-center justify-between rounded-2xl surface-inset p-4 border-none">
            <div className="space-y-0.5 pr-4">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-primary" />
                <Label htmlFor="auto-speak" className="text-sm font-semibold cursor-pointer">
                  Auto-pronounce words
                </Label>
                <Badge
                  variant={settings.autoSpeak ? 'default' : 'secondary'}
                  className={cn(
                    'text-[10px] px-2 py-0.5 font-semibold rounded-full shadow-neu-sm',
                    settings.autoSpeak ? 'bg-primary text-primary-foreground shadow-neu-primary' : 'text-muted-foreground bg-card'
                  )}
                >
                  {settings.autoSpeak ? 'ON' : 'OFF'}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Automatically read words aloud whenever they appear in Learn, Review, or Dictionary.
              </p>
            </div>
            <Switch
              id="auto-speak"
              data-testid="setting-auto-speak"
              checked={!!settings.autoSpeak}
              onCheckedChange={(checked) => {
                setSettings({ ...settings, autoSpeak: checked })
                setSaved((prev) => (prev ? { ...prev, autoSpeak: checked } : prev))
                useAppStore.getState().setAutoSpeak(checked)
                void api.updateSettings({ autoSpeak: checked }).catch(() => {})
              }}
            />
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const ok = speak('A little practice every day beats a lot of practice once.', {
                voice: settings.ttsVoice,
                rate: settings.ttsRate,
              })
              if (!ok) toast.error('Pronunciation is unavailable in this browser.')
            }}
            className="rounded-xl shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed"
          >
            <Volume2 className="h-4 w-4" />
            Test this voice
          </Button>

          <TtsDiagnostics voiceCount={voices.length} voices={voices} />
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader
          title="AI Mentor Engine"
          description="Choose your AI engine: OpenRouter (Claude, GPT-4o, Llama 3, DeepSeek), Google Gemini (Gemini 2.5 Flash), or local Ollama."
        />
        <div className="mt-4">
          <AiProviderSettingsForm />
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Reading" description="How big study text renders in Learn, Review and Dictation." />
        <div className="mt-4 space-y-4">
          <div>
            <Label>Text size</Label>
            <div className="mt-2.5 grid grid-cols-3 gap-3" role="radiogroup" aria-label="Study text size">
              {([
                { value: 'comfortable', label: 'Comfortable', hint: '48px heads' },
                { value: 'large', label: 'Large', hint: '56px heads' },
                { value: 'largest', label: 'Largest', hint: '64px heads' },
              ] as const).map((option) => {
                const active = settings.studyText === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSettings({ ...settings, studyText: option.value })}
                    className={cn(
                      'rounded-2xl p-4 text-left transition-all cursor-pointer border-none',
                      active
                        ? 'shadow-neu-pressed bg-card ring-1 ring-primary/40'
                        : 'bg-card shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed'
                    )}
                  >
                    <span className="block text-sm font-semibold">{option.label}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{option.hint}</span>
                    <span
                      aria-hidden="true"
                      className="mt-2 block truncate font-bold tracking-tight"
                      style={{ fontSize: option.value === 'comfortable' ? 20 : option.value === 'large' ? 24 : 28 }}
                    >
                      Abduct
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-2xl surface-inset p-4 border-none">
            <div className="min-w-0">
              <div className="text-sm font-medium">Focus mode</div>
              <div className="text-xs text-muted-foreground">Dim the sidebar and headers while studying (toggle with F)</div>
            </div>
            <Switch
              checked={focusMode}
              aria-label="Focus mode"
              onCheckedChange={(next) => useAppStore.getState().setFocusMode(next)}
            />
          </div>
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Daily rhythm" description="Small and daily beats big and rare." />
        <div className="mt-4">
          <Label htmlFor="daily-goal">Words per day — {settings.dailyGoal}</Label>
          <Slider
            id="daily-goal"
            min={5}
            max={50}
            step={5}
            value={[settings.dailyGoal]}
            onValueChange={([value]) => setSettings({ ...settings, dailyGoal: value })}
            className="mt-3"
            aria-label="Daily goal"
          />
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>5 — light</span>
            <span>25 — steady</span>
            <span>50 — intense</span>
          </div>
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Feel" description="Feedback you can switch off at any time." />
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between gap-3 rounded-2xl surface-inset p-4 border-none">
            <div className="min-w-0">
              <div className="text-sm font-medium">Sound</div>
              <div className="text-xs text-muted-foreground">A short chime when an answer is graded</div>
            </div>
            <Switch
              checked={sound}
              aria-label="Sound effects"
              onCheckedChange={(next) => {
                setSound(next)
                setSoundEnabled(next)
                if (next) playSound('correct')
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-2xl surface-inset p-4 border-none">
            <div className="min-w-0">
              <div className="text-sm font-medium">Haptics</div>
              <div className="text-xs text-muted-foreground">Gentle vibration on tap (mobile only)</div>
            </div>
            <Switch
              checked={haptics}
              aria-label="Haptic feedback"
              onCheckedChange={(next) => {
                setHaptics(next)
                setHapticsEnabled(next)
              }}
            />
          </div>
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Appearance" description="Match your system, or pick a mood." />
        <div className="mt-4 grid grid-cols-3 gap-2.5">
          {([
            { value: 'light', label: 'Light', icon: Sun },
            { value: 'dark', label: 'Dark', icon: Moon },
            { value: 'system', label: 'System', icon: Monitor },
          ] as const).map((option) => {
            const Icon = option.icon
            const active = (theme ?? 'system') === option.value
            return (
              <Button
                key={option.value}
                variant={active ? 'soft' : 'outline'}
                aria-pressed={active}
                onClick={() => {
                  setTheme(option.value)
                  // Mirror the value into the settings snapshot too: otherwise
                  // a later "Save changes" for another preference would POST
                  // the stale theme and silently revert this choice.
                  setSettings((prev) => (prev ? { ...prev, theme: option.value } : prev))
                  setSaved((prev) => (prev ? { ...prev, theme: option.value } : prev))
                  void api.updateSettings({ theme: option.value }).catch(() => {})
                }}
                className={cn('h-auto flex-col gap-1.5 py-4 rounded-2xl', active ? 'shadow-neu-primary' : 'shadow-neu-sm hover:shadow-neu')}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="text-xs font-semibold">{option.label}</span>
              </Button>
            )
          })}
        </div>

        <div className="mt-6 border-t border-border/50 pt-5">
          <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Accent Palette</Label>
          <p className="text-xs text-muted-foreground mt-0.5 mb-3">Custom color mood for highlights, focus rings, and primary actions.</p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {ACCENT_THEMES.map((t) => {
              const active = accentHue === t.hue
              return (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => setAccentHue(t.hue)}
                  className={cn(
                    'flex items-center gap-2 rounded-2xl p-3 transition-all text-xs font-semibold cursor-pointer border-none',
                    active ? 'shadow-neu-pressed bg-card ring-1 ring-primary/40' : 'bg-card shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed'
                  )}
                  title={t.name}
                >
                  <span className="h-3.5 w-3.5 rounded-full shadow-sm shrink-0" style={{ backgroundColor: t.color }} />
                  <span className="text-xs truncate">{t.name}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>

      <div className="surface rounded-3xl p-6 border-none">
        <SectionHeader title="Go deeper" description="Map your grammar and fluency with the coach." />
        <div className="mt-3">
          <GoToCoach />
        </div>
      </div>

      <div className="surface rounded-3xl border-destructive/30 p-6">
        <SectionHeader title="Danger zone" description="These actions cannot be undone." />
        <div className="mt-4">
          <AlertDialog onOpenChange={(open) => !open && setConfirmText('')}>
            <AlertDialogTrigger asChild>
              <Button variant="outline" className="text-destructive rounded-xl shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed">
                <Trash2 className="h-4 w-4" />
                Reset all progress
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent className="surface rounded-3xl shadow-neu-lg border-none">
              <AlertDialogHeader>
                <AlertDialogTitle>Reset all progress?</AlertDialogTitle>
                <AlertDialogDescription>
                  This erases review history, XP, streaks and statistics. Your decks and words stay. Type
                  RESET to confirm.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <Input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="RESET"
                aria-label="Type RESET to confirm"
                autoComplete="off"
                spellCheck={false}
                className="font-mono rounded-xl"
              />
              <AlertDialogFooter>
                <AlertDialogCancel className="rounded-xl shadow-neu-sm">Cancel</AlertDialogCancel>
                <AlertDialogAction
                  disabled={confirmText.trim().toUpperCase() !== 'RESET'}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50 rounded-xl"
                  onClick={async () => {
                    try {
                      await api.resetProgress()
                      // A saved mid-session position points at progress that
                      // no longer exists after a reset.
                      clearResume()
                      toast.success('Progress reset')
                      window.location.reload()
                    } catch {
                      toast.error('Reset failed')
                    }
                  }}
                >
                  Reset everything
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>

      {dirty ? (
        <div className="sticky bottom-20 z-30 md:bottom-4">
          <div className="surface rounded-2xl flex items-center justify-between gap-3 p-4 shadow-neu-lg border-none">
            <span className="text-sm font-semibold text-muted-foreground">Unsaved changes</span>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => saved && setSettings(saved)} disabled={saving} className="rounded-xl hover:shadow-neu-sm">
                Discard
              </Button>
              <Button size="sm" onClick={handleSave} disabled={saving} className="rounded-xl shadow-neu-primary active:shadow-neu-pressed">
                <Save className="h-4 w-4" />
                {saving ? 'Saving…' : 'Save changes'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function GoToCoach() {
  const navigate = useAppStore((s) => s.navigate)
  return (
    <Button variant="soft" onClick={() => navigate('coach')}>
      <Sparkles className="h-4 w-4" />
      Open the AI Coach
    </Button>
  )
}

/**
 * F-505: plain-language TTS diagnostics — what works, what doesn't, and the
 * concrete fix — so an empty voice list is actionable instead of mysterious.
 */
function TtsDiagnostics({ voiceCount, voices }: { voiceCount: number; voices: SpeechSynthesisVoice[] }) {
  const [engine] = useState(() => isSpeechSupported())
  const [recognition] = useState(() => {
    if (typeof window === 'undefined') return false
    const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }
    return !!(w.SpeechRecognition || w.webkitSpeechRecognition)
  })
  return (
    <div className="space-y-2.5 surface-inset rounded-2xl border border-border/50 p-4 text-xs shadow-neu-inset-sm" aria-label="Speech diagnostics">
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">Speech engine</span>
        <span className={cn('font-medium', engine ? 'text-success' : 'text-destructive')}>
          {engine ? 'Available' : 'Unavailable'}
        </span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">English voices</span>
        <span className={cn('font-medium', voiceCount ? 'text-success' : 'text-warning')}>
          {voiceCount ? `${voiceCount} found` : 'None found'}
        </span>
      </div>
      {voiceCount ? (
        <p className="line-clamp-2 text-muted-foreground">{voices.map((v) => v.name).join(', ')}</p>
      ) : (
        <p className="leading-relaxed text-warning">
          Fix: install a voice pack in your system settings (Language → Speech), or open LexiLearn in
          Firefox, which ships with voices. Everything except listening works in the meantime.
        </p>
      )}
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">Microphone practice</span>
        <span className={cn('font-medium', recognition ? 'text-success' : 'text-muted-foreground')}>
          {recognition ? 'Supported' : 'Not supported — use Chrome or Edge'}
        </span>
      </div>
    </div>
  )
}
