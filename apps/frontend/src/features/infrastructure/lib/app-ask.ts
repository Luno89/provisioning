import type { AppAsk, AppJobAction, DependencyWait } from '../types/deployment'
import { shownTime } from './dependency-lines'

const JOBS: Record<AppJobAction, string> = {
  'app-deploy': 'The deploy',
  'app-resize': 'The disk resize',
  'app-sync-config': 'The settings change',
  'app-destroy': 'The removal',
}

export const waitingSaid = (job: string, waiting: DependencyWait): string =>
  `${job} waits for ${waiting.name}, which isn't answering since ${shownTime(waiting.since)}: ${waiting.reason}. It starts when ${waiting.name} answers.`

export const refusedSaid = (job: string, refused: { why: string }): string =>
  `${job} was refused: ${refused.why}. Withdraw it, or ask again once Koala is fixed.`

export function askSaid(ask: AppAsk): string {
  if (ask.refused) return refusedSaid(JOBS[ask.action], ask.refused)
  return ask.waiting ? waitingSaid(JOBS[ask.action], ask.waiting) : `${JOBS[ask.action]} is starting.`
}
