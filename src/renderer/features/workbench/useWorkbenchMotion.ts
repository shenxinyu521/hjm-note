import { useSyncExternalStore } from 'react'
import { SPRING_SNAPPY } from '../../motion'

// A reading pane can remain mounted while the macOS accessibility setting changes.
const preference = typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-reduced-motion: reduce)')
const getReduced = () => preference?.matches ?? false

function subscribe(notify: () => void) {
  preference?.addEventListener('change', notify)
  return () => preference?.removeEventListener('change', notify)
}

export function useWorkbenchMotion() {
  const reduced = useSyncExternalStore(subscribe, getReduced, getReduced)
  return { reduced, spring: reduced ? { duration: 0 } : SPRING_SNAPPY }
}
