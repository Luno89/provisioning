import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { McpRequest } from '@koala/harness-types'
import { chatPackKeys } from '../api/chat-pack'
import { errorMessage } from '../../../api/client'
import { dismissMcpRequest, enableMcpRequest, listMcpRequests, listMcpServers, mcpKeys, setConversationServers } from '../api/mcp'
import { useWaitingList } from './useWaitingList'

export function useMcpServers(enabled: boolean) {
  return useQuery({ queryKey: mcpKeys.servers(), queryFn: listMcpServers, enabled })
}

export function useConversationMcp(conversationId: string | null | undefined, streaming = false) {
  const qc = useQueryClient()
  const id = conversationId ?? ''
  const { items: requests, unread } = useWaitingList<McpRequest>({
    key: mcpKeys.requests(id),
    list: () => listMcpRequests(id),
    enabled: Boolean(conversationId),
    streaming,
    settles: mcpKeys.all,
    what: 'MCP server requests',
  })

  const settled = () => {
    void qc.invalidateQueries({ queryKey: mcpKeys.all })
    void qc.invalidateQueries({ queryKey: chatPackKeys.conversations() })
  }
  const enable = useMutation({ mutationFn: (requestId: string) => enableMcpRequest(requestId), onSuccess: settled })
  const dismiss = useMutation({ mutationFn: (requestId: string) => dismissMcpRequest(requestId), onSuccess: settled })
  const choose = useMutation({ mutationFn: (servers: string[]) => setConversationServers(id, servers), onSuccess: settled })
  const failed = enable.error ?? dismiss.error ?? choose.error

  return {
    requests,
    unread,
    enable: (requestId: string) => enable.mutate(requestId),
    dismiss: (requestId: string) => dismiss.mutate(requestId),
    choose: (servers: string[]) => choose.mutate(servers),
    busy: enable.isPending || dismiss.isPending || choose.isPending,
    error: failed ? errorMessage(failed) || 'That did not go through.' : undefined,
  }
}
