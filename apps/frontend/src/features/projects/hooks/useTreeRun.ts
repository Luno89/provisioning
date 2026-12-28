import { useQuery } from '@tanstack/react-query'
import { getTreeRun, groveKeys } from '../api/grove'
import { unreadOf } from '../../../shared/lib/unread'
import { asksOf } from '../lib/tree-run'

export function useTreeRun(tree: { id: string; name: string }) {
  const read = useQuery({
    queryKey: groveKeys.run(tree.id),
    queryFn: () => getTreeRun(tree.id),
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 5_000 : 15_000),
  })
  return { status: read.data, asks: asksOf(read.data), unread: unreadOf({ [`run of ${tree.name}`]: read }) }
}
