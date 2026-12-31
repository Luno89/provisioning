import { firstUnread } from '../../../shared/lib/unread'
import { useTreeCards } from '../components/Workspace/useTreeCards'
import { aloneResult, aloneStanding } from '../lib/alone-work'
import type { Leaf } from '../lib/leaf-types'
import { useTreeRun } from './useTreeRun'

export function useAloneWork(tree: { id: string; name: string }, leaves: readonly Leaf[]) {
  const cards = useTreeCards(tree.id)
  const run = useTreeRun(tree)
  return {
    standing: aloneStanding({ plans: cards.plans, leaves, run: run.status, waiting: cards.count + run.asks.length }),
    result: aloneResult(leaves, tree.id),
    unread: firstUnread(run.unread, ...cards.unreads),
  }
}
