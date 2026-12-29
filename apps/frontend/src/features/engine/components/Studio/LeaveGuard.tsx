import { useBlocker } from '@tanstack/react-router'
import type { Unsaved } from '../../hooks/useUnsaved'

const button = 'rounded-md border border-[var(--bark-600)] px-3 py-1.5 text-xs text-slate-200 hover:bg-[var(--bark-700)]'

export default function LeaveGuard({ unsaved, what }: { unsaved: Unsaved; what: string }) {
  const leaving = useBlocker({
    shouldBlockFn: unsaved.losesEdits,
    enableBeforeUnload: unsaved.losesEdits,
    disabled: !unsaved.dirty,
    withResolver: true,
  })
  if (leaving.status !== 'blocked') return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="alertdialog" aria-label="Leave without saving?" className="max-w-sm space-y-3 rounded-lg border border-[var(--bark-600)] bg-[var(--bark-900)] p-4 shadow-2xl">
        <p className="text-sm text-slate-200">Your edits to {what} are not saved. Leaving now loses them.</p>
        <div className="flex justify-end gap-2">
          <button type="button" autoFocus onClick={leaving.reset} className={button}>Stay and keep editing</button>
          <button type="button" onClick={leaving.proceed} className={`${button} !text-red-300`}>Leave without saving</button>
        </div>
      </div>
    </div>
  )
}
