import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { unreadOf } from '../../../shared/lib/unread'

export function useWaitingList<T>({ key, list, enabled, streaming, settles, what }: {
  key: QueryKey
  list: () => Promise<T[]>
  enabled: boolean
  streaming: boolean
  settles: QueryKey
  what: string
}) {
  const qc = useQueryClient()
  const read = useQuery<T[]>({ queryKey: key, queryFn: list, enabled })

  const wasStreaming = useRef(streaming)
  useEffect(() => {
    if (wasStreaming.current && !streaming) void qc.invalidateQueries({ queryKey: settles })
    wasStreaming.current = streaming
  }, [streaming, qc, settles])

  return { items: read.data ?? [], unread: unreadOf({ [what]: read }), settled: () => { void qc.invalidateQueries({ queryKey: settles }) } }
}
