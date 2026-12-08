'use client'

import { useSyncExternalStore } from 'react'
import { api } from '@/lib/api'

/**
 * One shared nav-badge poller for the sidebar, mobile tabs and top bar.
 * Three independent 30 s pollers used to fire the same dashboard aggregation
 * three times; this external store keeps a single interval alive for as long
 * as at least one badge component is mounted.
 */
export type NavCounts = { due: number; fresh: number; streak: number }

const EMPTY: NavCounts = { due: 0, fresh: 0, streak: 0 }
let current: NavCounts = EMPTY
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null

async function pull() {
  try {
    const s = await api.getDashboardStats()
    const next = { due: s.dueCount, fresh: s.newCount, streak: s.streak }
    if (next.due !== current.due || next.fresh !== current.fresh || next.streak !== current.streak) {
      current = next
      for (const listener of listeners) listener()
    }
  } catch {
    // Offline / DB not ready: keep the last known counts.
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!timer) {
    void pull()
    timer = setInterval(pull, 30_000)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}

function getSnapshot(): NavCounts {
  return current
}

/** Stable server snapshot — the badges render as zero until the first pull. */
function getServerSnapshot(): NavCounts {
  return EMPTY
}

export function useNavCounts(): NavCounts {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
