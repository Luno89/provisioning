import { useQuery } from '@tanstack/react-query'
import { clientImportKeys, getImport } from '../api/client-import'
import { unreadOf } from '../../../shared/lib/unread'

const MOVING = new Set(['uploading', 'uploaded', 'importing'])

export function useClientImport(projectId: string | undefined) {
  const query = useQuery({
    queryKey: clientImportKeys.view(projectId ?? ''),
    queryFn: () => getImport(projectId!),
    enabled: Boolean(projectId),
    refetchInterval: (query) => (MOVING.has(query.state.data?.import?.state ?? '') ? 4000 : false),
  })
  return { view: query.data, unread: unreadOf({ 'import of a client\'s database': query }) }
}
