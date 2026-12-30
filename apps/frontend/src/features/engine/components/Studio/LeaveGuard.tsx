import { useBlocker } from '@tanstack/react-router'
import { LeaveQuestion } from '../../../../shared/components/LeaveQuestion'
import type { Unsaved } from '../../../platform'

export default function LeaveGuard({ unsaved }: { unsaved: Unsaved }) {
  const leaving = useBlocker({
    shouldBlockFn: unsaved.losesEdits,
    enableBeforeUnload: false,
    disabled: !unsaved.dirty,
    withResolver: true,
  })
  if (leaving.status !== 'blocked') return null
  return <LeaveQuestion what={unsaved.what} onStay={leaving.reset} onLeave={leaving.proceed} />
}
