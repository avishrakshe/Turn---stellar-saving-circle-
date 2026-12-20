// Hash routes, so invite links work on any static host without server rules.
import { useSyncExternalStore } from 'react'

const read = () => window.location.hash.replace(/^#\/?/, '')

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

export function useRoute(): { page: string; id?: string } {
  const [page = '', id] = useSyncExternalStore(subscribe, read).split('/')
  return { page, id }
}

export function go(path: string) {
  window.location.hash = `/${path}`
  window.scrollTo(0, 0)
}

export const inviteUrl = (circle: string) => `${window.location.origin}${window.location.pathname}#/join/${circle}`
