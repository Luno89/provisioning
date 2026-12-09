import type { AppAsk, AppJobAction } from '../types/deployment'
import { shownTime } from './dependency-lines'

const JOBS: Record<AppJobAction, string> = {
  'app-deploy': 'The deploy',
  'app-resize': 'The disk resize',
  'app-sync-config': 'The settings change',
  'app-destroy': 'The removal',
}

export interface WaitingOnTemporal {
  dependency: 'temporal'
  since: string
  reason: string
}

export const waitingSaid = (job: string, waiting: WaitingOnTemporal): string =>
  `${job} waits for Temporal, which isn't answering since ${shownTime(waiting.since)}: ${waiting.reason}. It starts when Temporal answers.`

export function askSaid(ask: AppAsk): string {
  return ask.waiting ? waitingSaid(JOBS[ask.action], ask.waiting) : `${JOBS[ask.action]} is starting.`
}
