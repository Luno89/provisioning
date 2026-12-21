import { useState } from 'react'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { useCan, useShellStore } from '../../platform'
import { dangerPanel, quietButton, refusalBlockers, useAccountRemovalPlace, useRemovalPreview, useRemoveMyAccount } from '../shared'
import { MyRemovalConfirm, RemovalBlockers } from './RemovalConfirm'
import { MyRemovalProgress } from './MyRemovalProgress'
import { safeHref } from '../../../shared/lib/safe-href'

function RemovedOnRoot() {
  const place = useAccountRemovalPlace(true)
  const unread = unreadOf({ 'place to delete your account': place })
  return (
    <div className={dangerPanel} data-testid="delete-account">
      <h4 className="text-lg font-bold text-white mb-1">Delete account</h4>
      <p className="text-xs text-slate-400 mb-3">
        Your account is kept by Koala, where you sign in, and this instance is part of it. Deleting it there removes the account and lets go of this instance; you are told exactly what goes before anything does.
      </p>
      {unread && <ReadFailed unread={unread} />}
      {place.data && <a href={safeHref(place.data)} className={`${quietButton} inline-block`}>Delete my account on Koala…</a>}
    </div>
  )
}

export function DeleteAccount() {
  return useCan()('manage-own-account') ? <DeleteHere /> : <RemovedOnRoot />
}

function DeleteHere() {
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const setUser = useShellStore((s) => s.setUser)
  const preview = useRemovalPreview(open)
  const remove = useRemoveMyAccount((started) => setRemoving(started.progress))

  const blockers = preview.data?.blockers.length ? preview.data.blockers : refusalBlockers(remove.error)
  const unread = unreadOf({ 'removal of your account': preview })

  if (removing) {
    return (
      <div className={`${dangerPanel} space-y-3`} data-testid="delete-account">
        <h4 className="text-lg font-bold text-white">Delete account</h4>
        <p className="text-sm text-slate-300">Your account is being removed, with everything in it, and you have been signed out everywhere.</p>
        <MyRemovalProgress progress={removing} />
        <button type="button" className={quietButton} onClick={() => setUser(null)}>Done</button>
      </div>
    )
  }

  return (
    <div className={dangerPanel}>
      <div className="flex items-center justify-between mb-1">
        <h4 className="text-lg font-bold text-white">Delete account</h4>
        {!open && <button type="button" className={quietButton} onClick={() => setOpen(true)}>Delete account…</button>}
      </div>
      <p className="text-xs text-slate-400">
        Removes your conversations, trees, memories, runs, repositories, workspaces and machines on the mesh. It cannot be undone.
      </p>
      {open && (
        <div className="mt-4 space-y-3" data-testid="delete-account">
          {preview.isLoading && <div className="text-sm text-slate-500">Checking what is still running…</div>}
          {unread && <ReadFailed unread={unread} />}
          {blockers.length > 0 && <RemovalBlockers blockers={blockers} />}
          {preview.data && blockers.length === 0 && (
            <>
              {preview.data.deletedProjects ? <p className="text-sm text-amber-300">This also deletes for good the {preview.data.deletedProjects} projects in Deleted projects.</p> : null}
              <MyRemovalConfirm email={preview.data.email} remove={remove} keep={<button type="button" className={quietButton} onClick={() => setOpen(false)}>Keep it</button>} />
            </>
          )}
        </div>
      )}
    </div>
  )
}
