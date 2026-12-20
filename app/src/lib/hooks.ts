import { useCallback, useEffect, useRef, useState } from 'react'
import { explain } from './chain.ts'
import { loadCircle } from './turn.ts'
import type { Circle } from './turn.ts'

/** Current time in unix seconds, ticking once a second. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 1_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** Loads once per `key`; `data` is undefined until the first answer. */
export function useLoad<T>(key: string | undefined, load: () => Promise<T>) {
  const [state, setState] = useState<{ key?: string; data?: T; error?: string }>({})
  const latest = useRef(load)
  latest.current = load
  useEffect(() => {
    if (!key) return
    let current = true
    latest.current().then(
      (data) => current && setState({ key, data }),
      (error) => current && setState({ key, error: explain(error) }),
    )
    return () => {
      current = false
    }
  }, [key])
  return state.key === key ? state : {}
}

const POLL_MS = 5_000

/** A circle, kept up to date while the page is visible. */
export function useCircle(id: string) {
  const [circle, setCircle] = useState<Circle | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Answers can arrive out of order; an older one must not replace a newer one.
  const asked = useRef(0)
  const shown = useRef(0)

  const refresh = useCallback(async () => {
    const turn = ++asked.current
    try {
      const next = await loadCircle(id)
      if (turn < shown.current) return
      shown.current = turn
      setCircle(next)
      setError(null)
    } catch (e) {
      if (turn >= shown.current) setError(explain(e))
    }
  }, [id])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [refresh])

  return { circle, error, refresh }
}
