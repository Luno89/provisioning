import { ago } from '../../projects'
import type { SessionListed } from '../types'

export function sessionLine(session: SessionListed, now = Date.now()): string {
  return [
    session.device ?? 'A browser',
    session.address ?? 'address not recorded',
    ...(session.signedInAt === null ? [] : [`signed in ${ago(new Date(session.signedInAt).toISOString(), now)}`]),
  ].join(' · ')
}
