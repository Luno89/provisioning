import { useSyncExternalStore } from 'react'

const PHONE = '(max-width: 760px)'

const listen = (changed: () => void): (() => void) => {
  const media = window.matchMedia(PHONE)
  media.addEventListener('change', changed)
  return () => media.removeEventListener('change', changed)
}

const narrow = (): boolean => window.matchMedia(PHONE).matches

export const usePhoneWidth = (): boolean => useSyncExternalStore(listen, narrow)
