'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  ArrowLeft, BookOpen, ChevronDown, ChevronRight, Ear, FolderPlus, FolderTree,
  Layers, Library as LibraryIcon, Pencil, Play, Plus, Search as SearchIcon, Star, Tag,
  Trash2, Upload, Volume2, X,
} from 'lucide-react'
import {
  api, type DeckDetail, type DeckSummary, type WordDTO, type CategorySummary,
} from '@/lib/api'
import { useAppStore } from '@/lib/store'
import { PageHeader } from '@/components/layout/page-header'
import { SegmentedControl } from '@/components/layout/segmented-control'
import { NextStep } from '@/components/layout/next-step'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { LearnView } from '@/features/learn/components/learn'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/feedback/empty-state'
import { WordCard } from '@/components/word-card'
import { WordFormDialog } from '@/features/library/components/word-form-dialog'
import { BulkAddWordsDialog } from '@/features/library/components/bulk-add-words-dialog'
import { ManageCategoriesDialog } from '@/features/library/components/manage-categories-dialog'
import { CategoryBadgeList } from '@/features/library/components/category-badge'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { CSV_FORMAT_HINT, CSV_PLACEHOLDER, parseCsv, splitCategoryNames } from '@/features/library/lib/csv-parser'
import { posKey } from '@/features/library/lib/pos'
import { speakWithPrefs } from '@/lib/tts'
import { playSound } from '@/lib/feel'
import { toast } from 'sonner'
import { cn, errorMessage } from '@/lib/utils'
import { listItem, stagger, useMotionSafe } from '@/lib/motion'
import { isTypingTarget } from '@/hooks/use-shortcuts'

export function LibraryView() {
  const libraryTab = useAppStore((s) => s.libraryTab)
  const setLibraryTab = useAppStore((s) => s.setLibraryTab)
  const { v, t } = useMotionSafe()

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <motion.div variants={v(stagger(0.04))} initial="hidden" animate="show" className="space-y-6">
        <motion.div variants={v(listItem)} transition={t()}>
          <PageHeader
            eyebrow="Library"
            icon={LibraryIcon}
            title="Your words, all in one place"
            description="Decks hold what you are studying. The dictionary searches everything you have ever added."
          />
        </motion.div>
        <motion.div variants={v(listItem)} transition={t()}>
          <SegmentedControl
            ariaLabel="Library sections"
            value={libraryTab}
            onChange={setLibraryTab}
            options={[
              { value: 'decks', label: 'Decks', icon: Layers },
              { value: 'dictionary', label: 'Dictionary', icon: SearchIcon },
            ]}
          />
        </motion.div>
        {libraryTab === 'decks' ? <DecksPanel /> : <DictionaryPanel />}
      </motion.div>
    </div>
  )
}

function DecksPanel() {
  const [decks, setDecks] = useState<DeckSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [createParentId, setCreateParentId] = useState<string | null>(null)
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const [expandedDeckIds, setExpandedDeckIds] = useState<Set<string>>(new Set())
  const navigate = useAppStore((s) => s.navigate)
  const setDictationDeckId = useAppStore((s) => s.setDictationDeckId)
  const setStudyDeckId = useAppStore((s) => s.setStudyDeckId)

  const deckIdSet = useMemo(() => new Set(decks.map((d) => d.id)), [decks])
  const rootDecks = useMemo(
    () => decks.filter((d) => !d.parentId || !deckIdSet.has(d.parentId)),
    [decks, deckIdSet]
  )
  const subDecksByParent = useMemo(() => {
    const map = new Map<string, DeckSummary[]>()
    for (const d of decks) {
      if (d.parentId && deckIdSet.has(d.parentId)) {
        const list = map.get(d.parentId) ?? []
        list.push(d)
        map.set(d.parentId, list)
      }
    }
    return map
  }, [decks, deckIdSet])

  const toggleExpand = (id: string) => {
    setExpandedDeckIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const load = useCallback(async () => {
    try {
      const data = await api.getDecks()
      setDecks(data)
      setLoadError(false)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  // One loader for mount and for post-mutation refreshes — no duplicate
  // synchronous setState in the effect body.
  useEffect(() => {
    const id = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(id)
  }, [load])

  const removeDeck = async (id: string) => {
    try {
      await api.deleteDeck(id)
      toast.success('Deck deleted')
      await load()
    } catch (e) {
      // Surface the server's reason (e.g. bundled decks cannot be deleted).
      toast.error(e instanceof Error && e.message ? e.message : 'Could not delete that deck')
    }
  }

  if (loading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-32 rounded-lg" />
        ))}
      </div>
    )
  }

  if (loadError && decks.length === 0) {
    return (
      <div className="space-y-4">
        <EmptyState
          icon={Layers}
          title="Could not load your decks"
          hint="Check your connection and try again — nothing was deleted."
          actionLabel="Retry"
          onAction={() => void load()}
        />
        <CreateDeckDialog
          open={createOpen}
          onOpenChange={(v) => {
            setCreateOpen(v)
            if (!v) setCreateParentId(null)
          }}
          initialParentId={createParentId}
          parentDecks={decks.map((d) => ({ id: d.id, name: d.name }))}
          onCreated={async (id) => {
            await load()
            if (id) navigate('library-deck', { deckId: id })
          }}
        />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground num">{decks.length} decks</p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setCategoriesOpen(true)}>
            <Tag className="h-4 w-4 mr-1 text-primary" />
            Categories
          </Button>
          <Button
            variant="soft"
            size="sm"
            onClick={() => {
              setCreateParentId(null)
              setCreateOpen(true)
            }}
          >
            <Plus className="h-4 w-4 mr-1" />
            New deck
          </Button>
        </div>
      </div>

      {rootDecks.length === 0 ? (
        <EmptyState
          icon={Layers}
          title="No decks yet"
          hint="A deck is just a group of words. Create one for whatever you are reading this week."
          actionLabel="Create your first deck"
          onAction={() => {
            setCreateParentId(null)
            setCreateOpen(true)
          }}
        />
      ) : (
        <ul className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {/* Plain list, not staggered: every card would be a live animation
              subscription, and deck counts grow with user data. The
              page-level fade covers the entrance. */}
          {rootDecks.map((deck) => {
            const children = subDecksByParent.get(deck.id) ?? []
            const isExpanded = expandedDeckIds.has(deck.id)
            return (
              <li key={deck.id}>
                <div className="surface lift group flex h-full flex-col justify-between p-5 rounded-3xl border-none transition-all duration-200">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        data-testid={`deck-card-${deck.id}`}
                        onClick={() => navigate('library-deck', { deckId: deck.id })}
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="block truncate text-base font-bold tracking-tight text-foreground group-hover:text-primary transition-colors">
                            {deck.name}
                          </span>
                          {deck.isCustom ? (
                            <Badge variant="outline" className="text-[10px] py-0 px-2 rounded-full shrink-0 text-muted-foreground shadow-neu-sm bg-card">
                              Custom
                            </Badge>
                          ) : (
                            <Badge variant="soft" className="text-[10px] py-0 px-2 rounded-full shrink-0 bg-primary-soft text-primary font-semibold shadow-neu-sm">
                              Curated
                            </Badge>
                          )}
                          {children.length > 0 ? (
                            <Badge variant="soft" className="text-[10px] py-0 px-2 rounded-full shrink-0 bg-primary/10 text-primary font-medium flex items-center gap-1 shadow-neu-sm">
                              <FolderTree className="h-3 w-3" />
                              {children.length} sub-deck{children.length === 1 ? '' : 's'}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="mt-1.5 block text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                          {deck.description || (deck.isCustom ? 'Personal study collection.' : 'Standard vocabulary deck.')}
                        </span>
                      </button>
                      {deck.isCustom ? (
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button size="icon" variant="ghost" className="h-8 w-8 rounded-xl text-muted-foreground hover:text-destructive hover:bg-destructive-soft transition-all cursor-pointer hover:shadow-neu-sm active:shadow-neu-pressed" aria-label={`Delete ${deck.name}`}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Delete “{deck.name}”?</AlertDialogTitle>
                              <AlertDialogDescription>
                                This removes the deck and its words{children.length > 0 ? ` plus its ${children.length} sub-deck(s)` : ''}. Progress on those words is
                                removed too, and this cannot be undone.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Keep deck</AlertDialogCancel>
                              <AlertDialogAction
                                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                onClick={() => void removeDeck(deck.id)}
                              >
                                Delete deck
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      ) : null}
                    </div>
                  </div>

                  <div>
                    {isExpanded && children.length > 0 ? (
                      <div className="mt-3 pt-3 border-t border-border/60 space-y-1.5">
                        <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider block mb-1">
                          Sub-decks ({children.length})
                        </span>
                        <div className="space-y-1.5">
                          {children.map((sub) => (
                            <button
                              key={sub.id}
                              type="button"
                              onClick={() => navigate('library-deck', { deckId: sub.id })}
                              aria-label={`Open sub-deck ${sub.name}`}
                              className="flex w-full items-center justify-between gap-2 p-2.5 rounded-2xl surface-inset border-none transition-all cursor-pointer group hover:shadow-neu-sm active:shadow-neu-pressed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                              <div className="min-w-0 flex-1 text-left">
                                <span className="block truncate text-xs font-semibold text-foreground group-hover:text-primary transition-colors">
                                  {sub.name}
                                </span>
                                <span className="text-[11px] text-muted-foreground num">
                                  {sub.wordCount} words
                                </span>
                              </div>
                              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground group-hover:text-primary transition-colors shrink-0" aria-hidden="true" />
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div className="mt-4 pt-3 border-t border-border/60 flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-muted-foreground num flex items-center gap-1.5">
                        <BookOpen className="h-3.5 w-3.5 text-primary/70" />
                        {deck.wordCount} words
                        {children.length > 0 && deck.directWordCount !== undefined && deck.directWordCount !== deck.wordCount ? (
                          <span className="font-normal text-muted-foreground/70">({deck.directWordCount} direct)</span>
                        ) : null}
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={(e) => {
                            e.stopPropagation()
                            setCreateParentId(deck.id)
                            setCreateOpen(true)
                          }}
                          className="h-8 px-2.5 text-xs font-medium cursor-pointer text-muted-foreground hover:text-foreground rounded-xl hover:shadow-neu-sm"
                          title="Create a sub-deck under this deck"
                        >
                          <FolderPlus className="h-3.5 w-3.5 mr-1 text-primary" />
                          Sub-deck
                        </Button>
                        {children.length > 0 ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleExpand(deck.id)
                            }}
                            className="h-8 px-2.5 text-xs font-medium cursor-pointer text-muted-foreground hover:text-foreground rounded-xl hover:shadow-neu-sm"
                            title={isExpanded ? 'Hide sub-decks' : 'Show sub-decks'}
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5 mr-1" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 mr-1" />
                            )}
                            {children.length}
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation()
                            setDictationDeckId(deck.id)
                            navigate('dictation')
                          }}
                          className="h-8 px-2.5 text-xs font-medium cursor-pointer rounded-xl shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed"
                          title={`Practice listening on ${deck.name}`}
                        >
                          <Ear className="h-3.5 w-3.5 mr-1 text-primary" />
                          Dictate
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation()
                            setStudyDeckId(deck.id)
                            navigate('library-deck', { deckId: deck.id })
                          }}
                          className="h-8 px-2.5 text-xs font-medium cursor-pointer rounded-xl shadow-neu-sm hover:shadow-neu active:shadow-neu-pressed"
                          title={`Study ${deck.name} endlessly`}
                        >
                          <Play className="h-3.5 w-3.5 mr-1 text-primary" />
                          Study
                        </Button>
                        <Button
                          size="sm"
                          variant="soft"
                          onClick={() => navigate('library-deck', { deckId: deck.id })}
                          className="h-8 px-3 text-xs font-semibold cursor-pointer rounded-xl shadow-neu-primary active:shadow-neu-pressed"
                        >
                          Open deck
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <CreateDeckDialog
        open={createOpen}
        onOpenChange={(v) => {
          setCreateOpen(v)
          if (!v) setCreateParentId(null)
        }}
        initialParentId={createParentId}
        parentDecks={decks.map((d) => ({ id: d.id, name: d.name }))}
        onCreated={async (id) => {
          await load()
          if (id) navigate('library-deck', { deckId: id })
        }}
      />

      <ManageCategoriesDialog
        open={categoriesOpen}
        onOpenChange={setCategoriesOpen}
        onCategoriesChanged={() => void load()}
      />
    </div>
  )
}

function CreateDeckDialog({
  open,
  onOpenChange,
  onCreated,
  initialParentId = null,
  parentDecks = [],
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (id?: string) => void
  initialParentId?: string | null
  parentDecks?: { id: string; name: string }[]
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [csv, setCsv] = useState('')
  const [parentId, setParentId] = useState<string>(initialParentId ?? '')
  const [creating, setCreating] = useState(false)
  const [fileError, setFileError] = useState('')
  const parsed = useMemo(() => (csv.trim() ? parseCsv(csv) : []), [csv])

  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => { setParentId(initialParentId ?? '') }, 0)
      return () => window.clearTimeout(id)
    }
  }, [open, initialParentId])

  const nameError =
    name.trim().length > 0 && name.trim().length < 2
      ? 'Use at least 2 characters.'
      : name.trim().length > 200
        ? 'Keep the name under 200 characters.'
        : ''

  const reset = () => {
    setName('')
    setDescription('')
    setCsv('')
    setFileError('')
    setParentId(initialParentId ?? '')
  }

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setFileError('')
    if (file.size > 1024 * 1024) {
      setFileError('That file is over 1 MB — paste a smaller list instead.')
      return
    }
    const reader = new FileReader()
    reader.onerror = () => setFileError('Could not read that file. Try pasting the text instead.')
    reader.onload = () => setCsv(String(reader.result || ''))
    reader.readAsText(file)
  }

  const submit = async () => {
    if (!name.trim()) {
      toast.error('Give the deck a name first.')
      return
    }
    if (name.trim().length < 2 || name.trim().length > 200) return
    if (parsed.length > 1000) {
      toast.error('At most 1000 words per deck at creation — split the list and import the rest after.')
      return
    }
    setCreating(true)
    try {
      const words = parsed.map((w) => ({ ...w, categories: splitCategoryNames(w.categories) }))
      const result = await api.createCustomDeck(name.trim(), description.trim(), words, parentId || undefined)
      if (result.skipped && result.skipped > 0) {
        toast.success(`Deck created with ${result.count} words, ${result.skipped} duplicate rows skipped`)
      } else {
        toast.success(
          result.count
            ? `Deck created with ${result.count} word${result.count === 1 ? '' : 's'}`
            : 'Deck created'
        )
      }
      reset()
      onOpenChange(false)
      onCreated(result.id)
    } catch (e) {
      toast.error(errorMessage(e, 'Could not create the deck'))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && creating) { toast.error('Deck is still being created — please wait.'); return } onOpenChange(v) }}>
      <DialogContent className="max-w-2xl" onEscapeKeyDown={(e) => { if (creating) e.preventDefault() }} onPointerDownOutside={(e) => { if (creating) e.preventDefault() }}>
        <DialogHeader>
          <DialogTitle>New deck</DialogTitle>
        </DialogHeader>
        <div className="max-h-[65vh] space-y-4 overflow-y-auto overscroll-contain pr-1">
          <div>
            <Label htmlFor="deck-name">Name</Label>
            <Input
              id="deck-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Words from my reading this week"
              aria-invalid={!!nameError}
              aria-describedby={nameError ? 'deck-name-error' : undefined}
            />
            {nameError ? (
              <p id="deck-name-error" className="mt-1.5 text-xs font-medium text-destructive">
                {nameError}
              </p>
            ) : null}
          </div>
          {parentDecks.length > 0 && (
            <div>
              <Label htmlFor="deck-parent">Parent deck (optional)</Label>
              <select
                id="deck-parent"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className="mt-1.5 flex h-10 w-full rounded-xl border border-border/70 bg-card px-3.5 py-2 text-sm shadow-neu-inset-sm transition-all focus-visible:border-primary focus-visible:shadow-neu-inset focus-visible:outline-none"
              >
                <option value="">None (top-level deck)</option>
                {parentDecks.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <Label htmlFor="deck-description">Description (optional)</Label>
            <Input
              id="deck-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Chapter 3 vocabulary"
              maxLength={2000}
            />
          </div>
          <div>
            <Label htmlFor="deck-csv">Words (optional) — one per line</Label>
            <p className="mt-1 text-xs text-muted-foreground">
              Format: <code className="rounded bg-muted px-1 py-0.5">{CSV_FORMAT_HINT}</code>
            </p>
            <Textarea
              id="deck-csv"
              value={csv}
              onChange={(e) => setCsv(e.target.value)}
              placeholder={CSV_PLACEHOLDER}
              className="mt-1.5 min-h-32 font-mono text-xs"
            />
          </div>
          <div className="flex items-center gap-3">
            <label
              htmlFor="deck-csv-file"
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-border/70 bg-card px-3.5 text-sm font-semibold shadow-neu-sm transition-all hover:border-primary-line hover:shadow-neu active:shadow-neu-pressed"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Upload file
            </label>
            <input id="deck-csv-file" type="file" accept=".csv,.txt" className="hidden" onChange={handleFile} />
            <span className="text-xs text-muted-foreground num">
              {parsed.length > 1000
                ? `${parsed.length} words — over the 1000-word limit`
                : parsed.length ? `${parsed.length} words ready` : 'CSV or tab-separated'}
            </span>
          </div>
          {fileError ? (
            <p className="text-xs font-medium text-destructive" role="alert">{fileError}</p>
          ) : null}
          {csv.trim() && parsed.length === 0 ? (
            <p className="text-xs font-medium text-amber-600" role="status">
              No valid rows found — every line was empty or a header. Check the format above.
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={creating}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={creating || !name.trim() || !!nameError}>
            {creating ? 'Creating…' : 'Create deck'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DictionaryPanel() {
  const searchQuery = useAppStore((s) => s.searchQuery)
  const setSearchQuery = useAppStore((s) => s.setSearchQuery)
  const navigate = useAppStore((s) => s.navigate)
  const [results, setResults] = useState<WordDTO[]>([])
  const [resultsFor, setResultsFor] = useState('')
  const [searchError, setSearchError] = useState(false)
  const [selected, setSelected] = useState<WordDTO | null>(null)
  const [cefrFilter, setCefrFilter] = useState<'all' | 'A' | 'B' | 'C'>('all')
  const [posFilter, setPosFilter] = useState<'all' | 'noun' | 'verb' | 'adj' | 'adv'>('all')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [categories, setCategories] = useState<CategorySummary[]>([])
  const [onlyStarred, setOnlyStarred] = useState(false)
  const [bookmarkedList, setBookmarkedList] = useState<string[]>([])
  const listRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void api.getCategories().then(setCategories).catch(() => {})
  }, [])

  useEffect(() => {
    const syncBookmarks = () => {
      try {
        const raw = localStorage.getItem('lexilearn-bookmarked-words')
        if (raw) setBookmarkedList(JSON.parse(raw))
        else setBookmarkedList([])
      } catch {}
    }
    syncBookmarks()
    window.addEventListener('lexilearn-bookmarks-changed', syncBookmarks)
    return () => window.removeEventListener('lexilearn-bookmarks-changed', syncBookmarks)
  }, [])

  const query = searchQuery
  const trimmed = query.trim()
  const pending = !!trimmed && resultsFor !== trimmed

  useEffect(() => {
    // With no query, the Starred chip still needs data: fetch exactly the
    // bookmarked words. Leaving this branch empty made the filter look broken.
    const wantStarred = onlyStarred && !trimmed
    if (!trimmed && !wantStarred) {
      // Deferred so the effect body never sets state synchronously
      // (react-hooks/set-state-in-effect).
      const id = window.setTimeout(() => {
        setResults([])
        setResultsFor('')
        setSelected(null)
      }, 0)
      return () => window.clearTimeout(id)
    }
    let cancelled = false
    const id = window.setTimeout(async () => {
      try {
        const list = wantStarred
          ? await api.getStarredWords(bookmarkedList)
          : await api.searchWords(trimmed)
        if (cancelled) return
        setResults(list)
        setSearchError(false)
      } catch {
        if (cancelled) return
        // Do not leave the previous query's words on screen under a new query:
        // that looked like a successful search with the wrong results.
        setResults([])
        setSearchError(true)
      } finally {
        if (!cancelled) setResultsFor(trimmed)
      }
    }, wantStarred ? 0 : 180)
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [bookmarkedList, onlyStarred, trimmed])

  const filteredResults = useMemo(() => {
    return results.filter((w) => {
      if (cefrFilter !== 'all' && (!w.cefr || !w.cefr.toUpperCase().startsWith(cefrFilter))) return false
      if (posFilter !== 'all' && posKey(w.pos) !== posFilter) return false
      if (categoryFilter !== 'all' && !w.categories?.some((c) => c.id === categoryFilter || c.name.toLowerCase() === categoryFilter.toLowerCase())) return false
      if (onlyStarred && !bookmarkedList.includes(w.word.toLowerCase())) return false
      return true
    })
  }, [results, cefrFilter, posFilter, categoryFilter, onlyStarred, bookmarkedList])

  // A selection that no longer matches the filtered list falls back to the
  // first result — derived, so no effect needs to clear it synchronously.
  const selectedValid = selected && filteredResults.some((w) => w.id === selected.id) ? selected : null
  const activeWord = selectedValid ?? filteredResults[0] ?? null

  // Keep the highlighted row visible while arrow-navigating.
  useEffect(() => {
    if (!activeWord || !listRef.current) return
    const el = listRef.current.querySelector<HTMLElement>(`[data-word-id="${activeWord.id}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeWord])

  // '/' hotkey to focus search bar from anywhere in dictionary panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === '/') {
        e.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (query) {
        e.preventDefault()
        setSearchQuery('')
        setSelected(null)
      } else {
        searchInputRef.current?.blur()
      }
      return
    }
    if (e.key === 'Enter' && activeWord) {
      e.preventDefault()
      setSelected(activeWord)
      playSound('tap')
      return
    }
    if (filteredResults.length === 0) return
    const currentIdx = activeWord ? filteredResults.findIndex((w) => w.id === activeWord.id) : -1
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const nextIdx = currentIdx < 0 ? 0 : Math.min(filteredResults.length - 1, currentIdx + 1)
      setSelected(filteredResults[nextIdx])
      playSound('tap')
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const prevIdx = currentIdx < 0 ? 0 : Math.max(0, currentIdx - 1)
      setSelected(filteredResults[prevIdx])
      playSound('tap')
    }
  }

  return (
    <div className="space-y-4">
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          ref={searchInputRef}
          value={query}
          onChange={(e) => {
            setSearchQuery(e.target.value)
            setSelected(null)
          }}
          onKeyDown={handleKeyDown}
          placeholder="Search your dictionary… (press / to search, ↑/↓ to navigate)"
          aria-label="Search your dictionary"
          autoComplete="off"
          spellCheck={false}
          className="h-11 pl-9 pr-9 shadow-neu-inset-sm"
        />
        {!query ? (
          <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 hidden sm:inline-flex h-5 items-center justify-center rounded-md border border-white/60 dark:border-white/10 bg-card px-1.5 font-mono text-[11px] font-semibold text-muted-foreground shadow-neu-sm">
            /
          </kbd>
        ) : (
          <button
            type="button"
            onClick={() => {
              setSearchQuery('')
              setSelected(null)
            }}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
            title="Clear search (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Filter Chips Bar — always available on the dictionary tab so
          "Starred" and level/type filters can be used without a query. */}
      {!pending ? (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mr-1">Level:</span>
          {(['all', 'A', 'B', 'C'] as const).map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setCefrFilter(lvl)}
              className={cn(
                'rounded-xl px-2.5 py-1 text-xs font-medium transition-all cursor-pointer',
                cefrFilter === lvl
                  ? 'bg-primary text-primary-foreground shadow-neu-primary font-semibold'
                  : 'bg-card shadow-neu-sm text-muted-foreground hover:shadow-neu hover:text-foreground active:shadow-neu-pressed'
              )}
            >
              {lvl === 'all' ? 'All' : `${lvl}-Level`}
            </button>
          ))}

          <div className="h-4 w-px bg-border/80 mx-1 hidden sm:block" />

          <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mr-1 hidden sm:inline">Type:</span>
          {(['all', 'noun', 'verb', 'adj', 'adv'] as const).map((pos) => (
            <button
              key={pos}
              type="button"
              onClick={() => setPosFilter(pos)}
              aria-pressed={posFilter === pos}
              className={cn(
                'rounded-xl px-2.5 py-1 text-xs font-medium transition-all cursor-pointer',
                posFilter === pos
                  ? 'bg-primary text-primary-foreground shadow-neu-primary font-semibold'
                  : 'bg-card shadow-neu-sm text-muted-foreground hover:shadow-neu hover:text-foreground active:shadow-neu-pressed'
              )}
            >
              {pos === 'all' ? 'All' : pos === 'adj' ? 'Adjective' : pos === 'adv' ? 'Adverb' : pos.charAt(0).toUpperCase() + pos.slice(1)}
            </button>
          ))}

          <div className="h-4 w-px bg-border/80 mx-1" />

          <button
            type="button"
            onClick={() => setOnlyStarred(!onlyStarred)}
            className={cn(
              'flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-medium transition-all cursor-pointer',
              onlyStarred
                ? 'bg-amber-500 text-white font-semibold shadow-neu-sm'
                : 'bg-card shadow-neu-sm text-muted-foreground hover:shadow-neu hover:text-foreground active:shadow-neu-pressed'
            )}
          >
            <Star className={cn('h-3.5 w-3.5', onlyStarred && 'fill-current')} />
            <span>Starred</span>
          </button>

          {categories.length > 0 && (
            <>
              <div className="h-4 w-px bg-border/80 mx-1 hidden sm:block" />
              <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mr-1 hidden sm:inline">Category:</span>
              <select
                aria-label="Filter by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-7 rounded-xl border-none bg-card shadow-neu-sm px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer focus:outline-hidden"
              >
                <option value="all">All categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.wordCount})
                  </option>
                ))}
              </select>
            </>
          )}

          <span className="ml-auto text-xs text-muted-foreground num" role="status">
            {filteredResults.length} {filteredResults.length === 1 ? 'word' : 'words'}
            {results.length >= 50 ? ' (top 50 — refine your search)' : ''}
          </span>
        </div>
      ) : null}

      {pending ? (
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-16 rounded-xl" />
          ))}
        </div>
      ) : !query.trim() ? (
        <EmptyState
          icon={BookOpen}
          title="Look up any word you have added"
          hint="Search works entirely offline — it matches words in your local dictionary."
          actionLabel="Browse decks"
          onAction={() => navigate('library', { libraryTab: 'decks' })}
        />
      ) : results.length === 0 ? (
        <EmptyState
          icon={SearchIcon}
          title={`Nothing matches “${query}”`}
          hint="Your dictionary only contains words you have added. Add this one to a deck to keep it."
          actionLabel="Add words to a deck"
          onAction={() => navigate('library', { libraryTab: 'decks' })}
        />
      ) : filteredResults.length === 0 ? (
        <div className="surface p-6 text-center space-y-2 rounded-2xl border-none">
          <p className="text-sm font-semibold text-foreground">
            {searchError ? "Couldn't search your dictionary." : 'No words match the selected filters.'}
          </p>
          {searchError ? (
            <p className="text-xs text-muted-foreground">The local server may be offline. Try again in a moment.</p>
          ) : null}
          {onlyStarred && bookmarkedList.length === 0 ? (
            <p className="text-xs text-muted-foreground">Star words with the ☆ button to build a favorites list first.</p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setCefrFilter('all')
              setPosFilter('all')
              setCategoryFilter('all')
              setOnlyStarred(false)
            }}
          >
            Reset filters
          </Button>
        </div>
      ) : (
        <>
          {/* Laptop Widescreen Split-Pane Layout */}
          <div className="hidden lg:grid lg:grid-cols-12 lg:gap-6 items-start">
            <div ref={listRef} role="listbox" aria-label="Dictionary results" className="lg:col-span-5 space-y-2 max-h-[calc(100vh-280px)] overflow-y-auto pr-1">
              {filteredResults.map((word) => {
                const isSelected = activeWord?.id === word.id
                return (
                  <div
                    key={word.id}
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={0}
                    data-word-id={word.id}
                    className={cn(
                      'surface flex items-center gap-1.5 p-3 rounded-2xl transition-all duration-150 cursor-pointer border-none',
                      isSelected ? 'shadow-neu-pressed bg-card ring-1 ring-primary/40' : 'hover:shadow-neu-sm'
                    )}
                    onClick={() => {
                      playSound('tap')
                      setSelected(word)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        playSound('tap')
                        setSelected(word)
                      }
                    }}
                  >
                    <div className="min-w-0 flex-1 px-1.5 py-1 text-left">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold">{word.word}</span>
                        {word.pos ? (
                          <span className={cn(
                            'text-[11px] px-1.5 py-0.2 rounded border font-medium lowercase',
                            word.pos.includes('noun') && 'badge-noun',
                            word.pos.includes('verb') && 'badge-verb',
                            word.pos.includes('adj') && 'badge-adj',
                            word.pos.includes('adv') && 'badge-adv',
                            !word.pos.match(/noun|verb|adj|adv/) && 'border-border/60 text-muted-foreground'
                          )}>
                            {word.pos}
                          </span>
                        ) : null}
                        {word.cefr ? (
                          <Badge variant="outline" className="font-mono text-xs px-1.5 py-0">
                            {word.cefr}
                          </Badge>
                        ) : null}
                      </div>
                      {word.definitions[0] ? (
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {word.definitions[0].text}
                        </span>
                      ) : null}
                      {word.categories && word.categories.length > 0 ? (
                        <div className="mt-1">
                          <CategoryBadgeList categories={word.categories} max={2} />
                        </div>
                      ) : null}
                    </div>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Hear ${word.word}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (!speakWithPrefs(word.word)) toast.error('Pronunciation is unavailable in this browser.')
                      }}
                    >
                      <Volume2 className="h-4 w-4" />
                    </Button>
                  </div>
                )
              })}
            </div>

            <div className="lg:col-span-7 sticky top-6">
              {activeWord ? <WordCard key={activeWord.id} word={activeWord} /> : null}
            </div>
          </div>

          {/* Mobile / Narrow Screen Drill-down View */}
          <div className="lg:hidden space-y-3">
            {selected ? (
              <div className="space-y-3">
                <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>
                  <ArrowLeft className="h-4 w-4" />
                  Back to results
                </Button>
                <WordCard key={selected.id} word={selected} />
              </div>
            ) : (
              <ul className="space-y-2">
                {filteredResults.map((word) => (
                  <li key={word.id} className="surface flex items-center gap-1 p-2 transition-colors duration-150 hover:border-primary-line">
                    <button
                      type="button"
                      onClick={() => {
                        playSound('tap')
                        setSelected(word)
                      }}
                      className="min-w-0 flex-1 rounded-md px-1.5 py-1.5 text-left"
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-semibold">{word.word}</span>
                          {word.pos ? <span className="text-xs italic text-muted-foreground">{word.pos}</span> : null}
                          {word.cefr ? (
                            <Badge variant="outline" className="font-mono text-xs">
                              {word.cefr}
                            </Badge>
                          ) : null}
                        </span>
                        {word.definitions[0] ? (
                          <span className="mt-0.5 block truncate text-sm text-muted-foreground">
                            {word.definitions[0].text}
                          </span>
                        ) : null}
                      </span>
                    </button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Hear ${word.word}`}
                      onClick={() => {
                        if (!speakWithPrefs(word.word)) toast.error('Pronunciation is unavailable in this browser.')
                      }}
                    >
                      <Volume2 className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  )
}

const STATUS_VARIANT: Record<string, 'outline' | 'soft' | 'success' | 'warning'> = {
  new: 'outline',
  learning: 'warning',
  reviewing: 'soft',
  mastered: 'success',
}

/** Words requested per deck-detail page. Matches the server default. */
const DECK_PAGE_SIZE = 30
/**
 * Hard ceiling on rows kept in the DOM. The seeded decks hold thousands of
 * words; without a cap, scrolling to the end mounted every row (each with
 * badges and three buttons) and the tab crawled. Refining the search is the
 * path to anything past this window.
 */
const MAX_RENDERED_ROWS = 300

type DeckWord = DeckDetail['words'][number]

/**
 * One deck row. Deliberately not a motion component: the list is paged, and
 * animating 500 staggered rows made the last row's entrance wait 10 seconds.
 * Only the first page is staggered now (see the two lists below).
 */
function DeckWordRow({
  word,
  onEdit,
  onDelete,
  readOnly = false,
}: {
  word: DeckWord
  onEdit: (w: DeckWord) => void
  onDelete: (w: DeckWord) => void
  readOnly?: boolean
}) {
  return (
    <div className="surface flex items-start justify-between gap-3 p-4 rounded-2xl border-none">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{word.word}</span>
          {word.pos ? (
            <span className="text-xs italic text-muted-foreground">{word.pos}</span>
          ) : null}
          {word.cefr ? (
            <Badge variant="outline" className="font-mono text-xs shadow-neu-sm bg-card">
              {word.cefr}
            </Badge>
          ) : null}
          {word.srs ? (
            <Badge variant={STATUS_VARIANT[word.srs.status] ?? 'outline'} className="capitalize shadow-neu-sm">
              {word.srs.status}
            </Badge>
          ) : null}
        </div>
        {word.definitions[0] ? (
          <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-muted-foreground">
            {word.definitions[0].text}
          </p>
        ) : null}
        {word.amharic ? (
          <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground" lang="am">{word.amharic}</p>
        ) : null}
        {word.categories && word.categories.length > 0 ? (
          <div className="mt-1.5">
            <CategoryBadgeList categories={word.categories} max={3} />
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          size="icon"
          variant="ghost"
          aria-label={`Hear ${word.word}`}
          className="h-8 w-8 rounded-xl hover:shadow-neu-sm active:shadow-neu-pressed transition-all"
          onClick={() => {
            if (!speakWithPrefs(word.word)) toast.error('Pronunciation is unavailable in this browser.')
          }}
        >
          <Volume2 className="h-4 w-4" />
        </Button>
        {!readOnly ? (
          <>
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Edit ${word.word}`}
              className="h-8 w-8 rounded-xl hover:shadow-neu-sm active:shadow-neu-pressed transition-all"
              onClick={() => onEdit(word)}
            >
              <Pencil className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Delete ${word.word}`}
              className="h-8 w-8 rounded-xl text-muted-foreground hover:text-destructive hover:shadow-neu-sm active:shadow-neu-pressed transition-all"
              onClick={() => onDelete(word)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </>
        ) : null}
      </div>
    </div>
  )
}

export function DeckDetailView() {
  const deckId = useAppStore((s) => s.deckId)
  const navigate = useAppStore((s) => s.navigate)
  const setDictationDeckId = useAppStore((s) => s.setDictationDeckId)
  // Deck metadata + server-side counts. The word list lives in `rows` because it
  // accumulates across pages and must not be replaced by each response.
  const [deck, setDeck] = useState<DeckDetail | null>(null)
  const [rows, setRows] = useState<DeckWord[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [pagesLoaded, setPagesLoaded] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState(false)
  const [filter, setFilter] = useState('')
  const [debouncedFilter, setDebouncedFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [categories, setCategories] = useState<CategorySummary[]>([])
  const [addOpen, setAddOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [subDeckCreateOpen, setSubDeckCreateOpen] = useState(false)
  const [editing, setEditing] = useState<DeckWord | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; word: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deckDeleteOpen, setDeckDeleteOpen] = useState(false)
  const [deletingDeck, setDeletingDeck] = useState(false)
  const [editDeckOpen, setEditDeckOpen] = useState(false)
  const [deckNameDraft, setDeckNameDraft] = useState('')
  const [deckDescDraft, setDeckDescDraft] = useState('')
  const [savingDeck, setSavingDeck] = useState(false)
  // Tapping "Study" on a deck row lands here ready to study: seed from the
  // one-shot store flag, then clear it so coming back to this same deck later
  // doesn't re-trigger. Clearing the store is not a React setState, so React
  // 19's cascade rule doesn't apply to it.
  const [studySeeded] = useState(() => useAppStore.getState().studyDeckId === deckId)
  const [studying, setStudying] = useState(studySeeded)
  const { v, t } = useMotionSafe()
  const setStudyDeckId = useAppStore((s) => s.setStudyDeckId)

  useEffect(() => {
    // Always consume the one-shot flag: on a match we already seeded `studying`,
    // on a mismatch the flag is stale and would auto-enter the wrong deck later.
    if (useAppStore.getState().studyDeckId !== null) {
      setStudyDeckId(null)
    }
    return () => {
      if (useAppStore.getState().studyDeckId !== null) {
        setStudyDeckId(null)
      }
    }
  }, [deckId, setStudyDeckId])

  const activeCategoryId = categoryFilter === 'all' ? null : categoryFilter
  const filtering = !!debouncedFilter || categoryFilter !== 'all'

  // Refs, not state: these are read inside stable callbacks and must not
  // retrigger effects or re-create the IntersectionObserver.
  const cursorRef = useRef<string | null>(null)
  const inFlightRef = useRef(false)
  const seqRef = useRef(0)
  const listTopRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  /** Deck id whose first page has already been scrolled to; avoids a scroll on first paint. */
  const scrolledForRef = useRef<string | null>(null)

  const refreshCategories = useCallback(async () => {
    try {
      setCategories(await api.getCategories())
    } catch {}
  }, [])

  useEffect(() => {
    const id = window.setTimeout(() => void refreshCategories(), 0)
    return () => window.clearTimeout(id)
  }, [refreshCategories])

  // Filtering happens server-side, so keystrokes are debounced into one
  // round trip per pause instead of one per key.
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedFilter(filter.trim()), 250)
    return () => window.clearTimeout(id)
  }, [filter])

  const loadFirstPage = useCallback(async () => {
    if (!deckId) return
    const seq = ++seqRef.current
    // A filter/deck change during loadMore used to leave loadingMore stuck
    // true (its finally block is generation-guarded), freezing infinite scroll.
    inFlightRef.current = false
    setLoading(true)
    setLoadingMore(false)
    setLoadMoreError(false)
    try {
      const detail = await api.getDeck(deckId, {
        limit: DECK_PAGE_SIZE,
        query: debouncedFilter,
        categoryId: activeCategoryId,
      })
      if (seqRef.current !== seq) return
      setDeck(detail)
      setRows(detail.words)
      cursorRef.current = detail.nextCursor
      setHasMore(!!detail.nextCursor)
      setPagesLoaded(1)
      // A reload (filter change, new word) can leave the reader scrolled past a
      // now-much-shorter list, so bring the list back into view.
      if (scrolledForRef.current !== null) {
        listTopRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      }
      scrolledForRef.current = deckId
    } catch {
      if (seqRef.current !== seq) return
      setDeck(null)
      setRows([])
      setHasMore(false)
    } finally {
      if (seqRef.current === seq) setLoading(false)
    }
  }, [deckId, debouncedFilter, activeCategoryId])

  const loadMore = useCallback(async () => {
    if (!deckId || inFlightRef.current || !cursorRef.current) return
    if (rows.length >= MAX_RENDERED_ROWS) return
    const seq = seqRef.current
    inFlightRef.current = true
    setLoadingMore(true)
    setLoadMoreError(false)
    try {
      const detail = await api.getDeck(deckId, {
        cursor: cursorRef.current,
        limit: DECK_PAGE_SIZE,
        query: debouncedFilter,
        categoryId: activeCategoryId,
      })
      // A filter change or deck switch started a newer request; drop this page.
      if (seqRef.current !== seq) return
      setDeck((prev) => prev && {
        ...prev,
        total: detail.total,
        filteredTotal: detail.filteredTotal,
        masteredCount: detail.masteredCount,
      })
      setRows((prev) => {
        // Keyset pagination shouldn't repeat rows, but a row added mid-scroll
        // can shift the boundary — dedupe so React keys stay unique.
        const seen = new Set(prev.map((w) => w.id))
        return prev.concat(detail.words.filter((w) => !seen.has(w.id)))
      })
      cursorRef.current = detail.nextCursor
      setHasMore(!!detail.nextCursor)
      setPagesLoaded((n) => n + 1)
    } catch {
      if (seqRef.current === seq) setLoadMoreError(true)
    } finally {
      inFlightRef.current = false
      if (seqRef.current === seq) setLoadingMore(false)
    }
  }, [deckId, debouncedFilter, activeCategoryId, rows.length])

  // Re-runs on first load, on every filter change, and on deck switch.
  useEffect(() => {
    if (!deckId) return
    const id = window.setTimeout(() => void loadFirstPage(), 0)
    return () => window.clearTimeout(id)
  }, [loadFirstPage, deckId])

  // Infinite scroll. `pagesLoaded` is in the deps on purpose: re-subscribing
  // makes IntersectionObserver re-report the sentinel's current state, so a
  // page too short to push the sentinel out of view keeps loading until it is.
  useEffect(() => {
    const el = sentinelRef.current
    // After a failure, wait for the explicit Retry button instead of
    // re-subscribing to a still-intersecting sentinel and hammering the API.
    if (!el || !hasMore || loading || loadingMore || loadMoreError || rows.length >= MAX_RENDERED_ROWS) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore()
      },
      { rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, pagesLoaded, loading, loadingMore, loadMore, loadMoreError, rows.length])

  const removeWord = async (wordId: string) => {
    // Optimistic: drop the row and keep scroll position and the loaded window.
    setRows((prev) => prev.filter((w) => w.id !== wordId))
    // The row was on screen, so it matched the active filter and was in the
    // deck — both counts go down by one.
    setDeck((prev) => prev && {
      ...prev,
      total: Math.max(0, prev.total - 1),
      filteredTotal: Math.max(0, prev.filteredTotal - 1),
    })
    setDeleting(true)
    try {
      await api.deleteWord(wordId)
      toast.success('Word removed')
    } catch (e) {
      toast.error(errorMessage(e, 'Could not remove that word'))
      // Reconcile against the server rather than guess.
      void loadFirstPage()
    } finally {
      setDeleting(false)
      setDeleteTarget(null)
    }
  }

  /** Patch a single edited row in place — no refetch, no scroll jump. */
  const patchWord = useCallback((updated: DeckWord) => {
    setRows((prev) => prev.map((w) => (w.id === updated.id ? updated : w)))
  }, [])

  if (!deckId) {
    return (
      <EmptyState
        icon={Layers}
        title="No deck selected"
        hint="Pick a deck from your library to see the words inside it."
        actionLabel="Back to library"
        onAction={() => navigate('library', { libraryTab: 'decks' })}
      />
    )
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4" aria-busy="true">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-11 w-full rounded-lg" />
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-16 rounded-lg" />
        ))}
      </div>
    )
  }

  if (!deck) {
    return (
      <EmptyState
        icon={Layers}
        title="That deck is not available"
        hint="It may have been deleted — or loading failed. Your other decks are untouched."
        actionLabel="Retry"
        onAction={() => {
          void loadFirstPage()
        }}
        secondary={
          <Button variant="ghost" size="sm" onClick={() => navigate('library', { libraryTab: 'decks' })}>
            Back to library
          </Button>
        }
      />
    )
  }

  // Inline study mode for this deck — same recall → meaning → spell flow as
  // Learn, but it endlessly reshuffles this deck's words until you close it.
  if (studying) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex items-center justify-between gap-3">
          <Button variant="ghost" size="sm" onClick={() => setStudying(false)} className="-ml-2 cursor-pointer">
            <ArrowLeft className="h-4 w-4" />
            Back to deck
          </Button>
          <span className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
            {deck.name} · endless
          </span>
        </div>
        <LearnView mode="deck" deckId={deck.id} deckName={deck.name} />
      </div>
    )
  }

  const firstPage = rows.slice(0, DECK_PAGE_SIZE)
  const appended = rows.slice(DECK_PAGE_SIZE)

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <nav aria-label="Deck hierarchy" className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap">
        <button
          type="button"
          onClick={() => navigate('library', { libraryTab: 'decks' })}
          className="hover:text-foreground transition-colors inline-flex items-center gap-1 cursor-pointer font-medium"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Decks
        </button>
        {deck.ancestors?.map((anc) => (
          <span key={anc.id} className="inline-flex items-center gap-1.5">
            <span className="opacity-40">/</span>
            <button
              type="button"
              onClick={() => navigate('library-deck', { deckId: anc.id })}
              className="hover:text-foreground transition-colors truncate max-w-40 cursor-pointer"
            >
              {anc.name}
            </button>
          </span>
        ))}
        <span className="opacity-40">/</span>
        <span className="text-foreground font-semibold truncate max-w-48">{deck.name}</span>
      </nav>

      <PageHeader
        eyebrow={deck.isCustom ? 'Custom deck' : 'Curated deck'}
        icon={Layers}
        title={deck.name}
        description={
          deck.description ||
          `${deck.total} direct words · ${deck.masteredCount} mastered${deck.subDecks && deck.subDecks.length > 0 ? ` · ${deck.subDecks.length} sub-deck${deck.subDecks.length === 1 ? '' : 's'}` : ''}`
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setSubDeckCreateOpen(true)}>
              <FolderPlus className="h-4 w-4" />
              Sub-deck
            </Button>
            {deck.isCustom ? (
              <Button variant="outline" size="sm" onClick={() => setBulkOpen(true)}>
                <Upload className="h-4 w-4" />
                Import
              </Button>
            ) : null}
            <Button
              variant="soft"
              size="sm"
              onClick={() => {
                setDictationDeckId(deck.id)
                navigate('dictation')
              }}
            >
              <Ear className="h-4 w-4" />
              Dictate
            </Button>
            <Button
              variant="soft"
              size="sm"
              onClick={() => setStudying((s) => !s)}
              aria-pressed={studying}
            >
              <Play className="h-4 w-4" />
              {studying ? 'Close study' : 'Study deck'}
            </Button>
            {deck.isCustom ? (
              <>
                <Button size="sm" onClick={() => setAddOpen(true)}>
                  <Plus className="h-4 w-4" />
                  Add word
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDeckNameDraft(deck.name)
                    setDeckDescDraft(deck.description ?? '')
                    setEditDeckOpen(true)
                  }}
                >
                  <Pencil className="h-4 w-4" />
                  Edit deck
                </Button>
                <Button variant="outline" size="sm" onClick={() => setDeckDeleteOpen(true)}>
                  <Trash2 className="h-4 w-4" />
                  Delete deck
                </Button>
              </>
            ) : null}
          </>
        }
      />

      {deck.subDecks && deck.subDecks.length > 0 && (
        <div className="space-y-3 rounded-3xl surface p-5 border-none">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderTree className="h-4 w-4 text-primary" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Sub-decks ({deck.subDecks.length})
              </h3>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs cursor-pointer text-muted-foreground hover:text-foreground rounded-xl hover:shadow-neu-sm"
              onClick={() => setSubDeckCreateOpen(true)}
            >
              <Plus className="h-3.5 w-3.5 mr-1" />
              Add sub-deck
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {deck.subDecks.map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => navigate('library-deck', { deckId: sub.id })}
                className="group flex flex-col text-left rounded-2xl surface-inset p-3.5 border-none transition-all hover:shadow-neu-sm active:shadow-neu-pressed cursor-pointer"
              >
                <div className="flex w-full items-start justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                    {sub.name}
                  </span>
                  <Badge variant="soft" className="shrink-0 text-xs shadow-neu-sm bg-card">
                    {sub.wordCount} {sub.wordCount === 1 ? 'word' : 'words'}
                  </Badge>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {deck.total === 0 ? (
        <EmptyState
          icon={Plus}
          title={deck.subDecks && deck.subDecks.length > 0 ? "No direct words in this deck" : "This deck is empty"}
          hint={
            deck.subDecks && deck.subDecks.length > 0
              ? "Words in sub-decks are included automatically during study sessions. You can also add words directly to this deck."
              : "Add words one at a time, paste a whole list to import, or add sub-decks to organize topics."
          }
          actionLabel="Add direct word"
          onAction={() => setAddOpen(true)}
          secondary={
            deck.subDecks && deck.subDecks.length > 0 ? (
              <Button variant="ghost" size="sm" onClick={() => setBulkOpen(true)}>
                Import a list instead
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setSubDeckCreateOpen(true)}>
                Create a sub-deck
              </Button>
            )
          }
        />
      ) : (
        <>
          <div ref={listTopRef} className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-48 flex-1">
                <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter this deck…"
                  aria-label="Filter words in this deck"
                  className="pl-9"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              {categories.length > 0 && (
                <select
                  aria-label="Filter deck by category"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="h-9 rounded-xl border border-border/70 bg-card px-3 text-xs font-semibold text-foreground shadow-neu-sm hover:shadow-neu hover:border-primary-line/50 transition-all cursor-pointer focus:outline-hidden"
                >
                  <option value="all">All categories</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
              <span className="text-sm text-muted-foreground num" role="status" aria-live="polite" data-testid="deck-filter-count">
                showing {rows.length} of {deck.filteredTotal}
                {filtering ? ` · ${deck.total} in deck` : ''}
              </span>
            </div>

            {rows.length === 0 ? (
              loadingMore || loading ? null : (
                <EmptyState
                  icon={SearchIcon}
                  title={`No words match “${filter}”`}
                  hint="Try a shorter search, or clear the filter to see the whole deck."
                  actionLabel="Clear filter"
                  onAction={() => {
                    setFilter('')
                    setCategoryFilter('all')
                  }}
                />
              )
            ) : (
              <>
                {/* First page staggers in. Later pages are plain <li>s: replaying a
                    stagger cascade per page is exactly the jank we removed. */}
                <motion.ul variants={v(stagger(0.02))} initial="hidden" animate="show" className="space-y-2">
                  {firstPage.map((word) => (
                    <motion.li key={word.id} variants={v(listItem)} transition={t()} className="cv-auto">
                      <DeckWordRow
                        word={word}
                        readOnly={!deck.isCustom}
                        onEdit={setEditing}
                        onDelete={(w) => setDeleteTarget({ id: w.id, word: w.word })}
                      />
                    </motion.li>
                  ))}
                </motion.ul>
                {appended.length > 0 && (
                  <ul className="space-y-2">
                    {appended.map((word) => (
                      <li key={word.id} className="cv-auto">
                        <DeckWordRow
                          word={word}
                          readOnly={!deck.isCustom}
                          onEdit={setEditing}
                          onDelete={(w) => setDeleteTarget({ id: w.id, word: w.word })}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>

          {/* Sentinel: loads the next page as the reader approaches the end. */}
          {rows.length > 0 && (
            <div ref={sentinelRef} aria-hidden="true" className="h-px" />
          )}

          {loadingMore && (
            <div className="space-y-2" aria-busy="true" role="status">
              <span className="sr-only">Loading more words…</span>
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-16 rounded-lg" />
              ))}
            </div>
          )}

          {loadMoreError && (
            <div className="surface flex items-center justify-between gap-3 rounded-lg border border-dashed border-border/70 p-3">
              <p className="text-sm text-muted-foreground">
                Could not load more words — {rows.length} of {deck.filteredTotal} shown.
              </p>
              <Button size="sm" variant="outline" onClick={() => void loadMore()}>
                Retry
              </Button>
            </div>
          )}

          {hasMore && rows.length >= MAX_RENDERED_ROWS && (
            <p className="py-2 text-center text-xs text-muted-foreground num" role="status">
              Showing the first {MAX_RENDERED_ROWS} words — use search to narrow the deck.
            </p>
          )}

          {!hasMore && rows.length > 0 && !filtering && (
            <p className="py-2 text-center text-xs text-muted-foreground num">
              That&apos;s every word in this deck.
            </p>
          )}

          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <NextStep
              title="Study new words"
              hint="Learn pulls from all decks — spaced repetition decides what to show."
              actionLabel="Start learning"
              onAction={() => navigate('learn')}
            />
            <NextStep
              title="Hear this deck"
              hint="Hear it, say it, type every word."
              actionLabel="Start dictation"
              onAction={() => {
                setDictationDeckId(deck.id)
                navigate('dictation')
              }}
            />
          </div>
        </>
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{deleteTarget?.word}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Its review history goes with it. Other words in this deck are untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Keep word</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleting}
              onClick={() => { if (deleteTarget) void removeWord(deleteTarget.id) }}
            >
              {deleting ? 'Removing…' : 'Remove word'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deckDeleteOpen} onOpenChange={(open) => { if (!open && !deletingDeck) setDeckDeleteOpen(false) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deck.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the deck, its sub-decks, every word inside them and their review
              history. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingDeck}>Keep deck</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deletingDeck}
              onClick={async () => {
                setDeletingDeck(true)
                try {
                  await api.deleteDeck(deck.id)
                  toast.success('Deck deleted')
                  navigate('library', { libraryTab: 'decks' })
                } catch (e) {
                  toast.error(errorMessage(e, 'Could not delete the deck'))
                } finally {
                  setDeletingDeck(false)
                  setDeckDeleteOpen(false)
                }
              }}
            >
              {deletingDeck ? 'Deleting…' : 'Delete deck'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={editDeckOpen} onOpenChange={(open) => { if (!open && !savingDeck) setEditDeckOpen(false) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit deck</DialogTitle>
            <DialogDescription>Rename the deck or update its description.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <Label htmlFor="deck-name">Name</Label>
              <Input id="deck-name" value={deckNameDraft} onChange={(e) => setDeckNameDraft(e.target.value)} maxLength={200} />
            </div>
            <div>
              <Label htmlFor="deck-desc">Description</Label>
              <Textarea id="deck-desc" value={deckDescDraft} onChange={(e) => setDeckDescDraft(e.target.value)} maxLength={2000} className="min-h-[80px]" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDeckOpen(false)} disabled={savingDeck}>Cancel</Button>
            <Button
              disabled={savingDeck || !deckNameDraft.trim()}
              onClick={async () => {
                setSavingDeck(true)
                try {
                  await api.updateDeck(deck.id, { name: deckNameDraft.trim(), description: deckDescDraft.trim() || null })
                  toast.success('Deck updated')
                  setDeck((prev) => prev && { ...prev, name: deckNameDraft.trim(), description: deckDescDraft.trim() || null })
                  setEditDeckOpen(false)
                } catch (e) {
                  toast.error(errorMessage(e, 'Could not update the deck'))
                } finally {
                  setSavingDeck(false)
                }
              }}
            >
              {savingDeck ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <WordFormDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onSaved={async () => {
          // A new word sorts last (newest createdAt), so it isn't in any loaded
          // page — reload from the top rather than pretend it is on screen.
          await loadFirstPage()
          void refreshCategories()
        }}
        deckId={deck.id}
      />
      <WordFormDialog
        key={editing?.id ?? 'closed'}
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null)
        }}
        onSaved={async (saved) => {
          if (saved) patchWord({ ...saved, srs: editing?.srs ?? null })
          void refreshCategories()
        }}
        deckId={deck.id}
        initialValues={
          editing
            ? {
                id: editing.id,
                word: editing.word,
                pos: editing.pos ?? '',
                ipa: editing.ipa ?? '',
                definition: editing.definitions[0]?.text ?? '',
                example: editing.examples[0] ?? '',
                cefr: editing.cefr ?? '',
                synonyms: editing.synonyms.join(', '),
                antonyms: editing.antonyms.join(', '),
                amharic: editing.amharic ?? '',
                categories: editing.categories ?? [],
              }
            : undefined
        }
      />
      <BulkAddWordsDialog
        deckId={deck.id}
        deckName={deck.name}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onImported={async () => {
          await loadFirstPage()
          void refreshCategories()
        }}
      />
      <CreateDeckDialog
        open={subDeckCreateOpen}
        onOpenChange={setSubDeckCreateOpen}
        initialParentId={deck.id}
        parentDecks={[{ id: deck.id, name: deck.name }]}
        onCreated={async (id) => {
          if (id) {
            navigate('library-deck', { deckId: id })
          } else {
            await loadFirstPage()
          }
        }}
      />
    </div>
  )
}
