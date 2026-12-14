import { useSyncExternalStore } from 'react'

const QUERY = '(max-width: 767px)'
const mq = typeof window !== 'undefined' ? window.matchMedia(QUERY) : null
const subscribe = (cb) => {
  mq?.addEventListener('change', cb)
  return () => mq?.removeEventListener('change', cb)
}

/** True on phone-width screens: the app switches to the bottom-tab layout (§10). */
export function useIsMobile() {
  return useSyncExternalStore(subscribe, () => !!mq?.matches, () => false)
}
