import { useInfiniteQuery } from '@tanstack/react-query'
import { listCollaboratorSignIns, peopleKeys, type CollaboratorSignIn } from '../api/people'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const signInLine = (signIn: CollaboratorSignIn): string => [
  signIn.person,
  when(signIn.at),
  signIn.device ?? 'device not known',
  signIn.address ?? 'address not known',
  ...(signIn.app ? [signIn.app] : []),
  ...(signIn.newBrowser ? ['a new browser'] : []),
  ...(signIn.noLongerHere ? ['no longer on any project'] : []),
].join(' · ')

export function CollaboratorSignIns() {
  const read = useInfiniteQuery({
    queryKey: peopleKeys.signIns(),
    queryFn: ({ pageParam }) => listCollaboratorSignIns(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.older,
  })
  const unread = unreadOf({ 'sign-ins of the people here': read })
  const signIns = read.data?.pages.flatMap((page) => page.signIns)
  return (
    <div className="space-y-2" data-testid="collaborator-sign-ins">
      <h4 className="text-lg font-bold text-white">Sign-ins of the people here</h4>
      <p className="text-xs text-slate-400">When and from where each person you share this Koala with signed in to it or to one of its apps. Each stays here for a year, also after you take the person off everything. They are told that you see this.</p>
      {unread && <ReadFailed unread={unread} />}
      {signIns?.length === 0 && <p className="text-sm text-slate-400">Nobody you share this Koala with has signed in yet.</p>}
      {signIns && signIns.length > 0 && (
        <ul className="space-y-1 text-[12px] text-slate-300">
          {signIns.map((signIn) => <li key={signIn.id}>{signInLine(signIn)}</li>)}
        </ul>
      )}
      {read.hasNextPage && (
        <button type="button" disabled={read.isFetchingNextPage} onClick={() => void read.fetchNextPage()} className="rounded-md border border-[var(--bark-700)] px-2 py-0.5 text-[11px] text-slate-300 hover:text-slate-100 disabled:opacity-40">{read.isFetchingNextPage ? 'Reading…' : 'Show older'}</button>
      )}
    </div>
  )
}
