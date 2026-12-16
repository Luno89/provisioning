import type { DownloadShown, LoadProgressShown, StartupPhase } from '../types/deployment'

const PHASES: readonly { phase: StartupPhase; label: string }[] = [
  { phase: 'downloading', label: 'Downloading the model' },
  { phase: 'loading-weights', label: 'Loading weights' },
  { phase: 'compiling', label: 'Compiling' },
  { phase: 'warming-up', label: 'Warming up' },
  { phase: 'ready', label: 'Ready' },
]

export interface StartupStep {
  phase: StartupPhase
  label: string
  state: 'done' | 'now' | 'later'
}

export function startupSteps(now: StartupPhase): StartupStep[] {
  const at = PHASES.findIndex((one) => one.phase === now)
  return PHASES.map((one, index) => ({ ...one, state: index < at ? 'done' : index === at ? 'now' : 'later' }))
}

export interface DownloadWords {
  amount: string
  percent: number
  rate: string
  left?: string
}

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`
const rateOf = (perSecond: number): string => (perSecond >= 1e6 ? `${Math.round(perSecond / 1e6)} MB/s` : `${Math.round(perSecond / 1e3)} KB/s`)

function leftOf(download: DownloadShown): string | undefined {
  if (download.stalled || download.bytesPerSecond <= 0) return undefined
  const minutes = Math.round((download.total - download.done) / download.bytesPerSecond / 60)
  return minutes < 1 ? 'less than a minute left' : `about ${minutes} min left`
}

export function downloadWords(download: DownloadShown): DownloadWords {
  const left = leftOf(download)
  return {
    amount: `${gigabytes(download.done)} of ${gigabytes(download.total)}`,
    percent: download.total > 0 ? Math.floor((download.done / download.total) * 100) : 0,
    rate: rateOf(download.bytesPerSecond),
    ...(left ? { left } : {}),
  }
}

export type LoadWords = { amount: string; percent: number } | { note: string }

export function loadWords(load: LoadProgressShown): LoadWords {
  if (load.phase === 'preparing') return { note: 'Preparing weights to load…' }
  if (load.phase === 'starting') return { note: 'Starting model engine…' }
  const total = load.totalBytes ?? 0
  const read = load.readBytes ?? 0
  if (total > 0) return { amount: `${gigabytes(read)} of ${gigabytes(total)}`, percent: Math.floor((read / total) * 100) }
  return { note: 'Reading weights…' }
}
