'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Visual "speaking" state with a single cancellable timer. Event handlers and
 * effects both used to start bare setTimeout(() => setSpeaking(false)), which
 * could fire after the component unmounted (or after a second replay).
 */
export function useSpeakingTimer() {
  const [speaking, setSpeaking] = useState(false)
  const timer = useRef<number | null>(null)

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
  }, [])

  const markSpeaking = useCallback(() => {
    setSpeaking(true)
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setSpeaking(false)
      timer.current = null
    }, 1400)
  }, [])

  return { speaking, markSpeaking }
}
