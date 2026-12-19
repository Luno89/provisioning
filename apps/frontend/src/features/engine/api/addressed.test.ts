import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'put', 'patch', 'delete'))
import { applyAction, getActionProgress, rejectAction } from './actions'
import { deleteChatConversation, getChatConversation, patchChatConversation } from './chat-pack'
import { acceptTask, answerRun, approveRunCall, cancelRun, dropTask } from './engine'
import { dismissMcpRequest, enableMcpRequest, setConversationServers } from './mcp'
import { decideApproval } from './pending-approvals'
import { api } from '../../../api/client'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const { get, post, put, patch, delete: del } = answeringApi(api)

describe('the engine, asked about a thing by an id whatever it carries', () => {
  it('applies, rejects and follows the action it names', async () => {
    await applyAction(AWKWARD_ID)
    await rejectAction(AWKWARD_ID)
    await getActionProgress(AWKWARD_ID)
    expect(post).toHaveBeenCalledWith(`/actions/${AWKWARD_SEGMENT}/apply`)
    expect(post).toHaveBeenCalledWith(`/actions/${AWKWARD_SEGMENT}/reject`)
    expect(get).toHaveBeenCalledWith(`/actions/${AWKWARD_SEGMENT}/progress`)
  })

  it('reads, changes and removes the conversation it names', async () => {
    await getChatConversation(AWKWARD_ID)
    await patchChatConversation(AWKWARD_ID, { modelId: 'm' })
    await deleteChatConversation(AWKWARD_ID)
    expect(get).toHaveBeenCalledWith(`/conversations/${AWKWARD_SEGMENT}`)
    expect(patch).toHaveBeenCalledWith(`/conversations/${AWKWARD_SEGMENT}`, { modelId: 'm' })
    expect(del).toHaveBeenCalledWith(`/conversations/${AWKWARD_SEGMENT}`)
  })

  it('accepts and drops the task it names', async () => {
    await acceptTask(AWKWARD_ID)
    await dropTask(AWKWARD_ID)
    expect(post).toHaveBeenCalledWith(`/engine/tasks/${AWKWARD_SEGMENT}/accept`, {})
    expect(post).toHaveBeenCalledWith(`/engine/tasks/${AWKWARD_SEGMENT}/drop`, {})
  })

  it('answers, approves a call of and cancels the run it names', async () => {
    await answerRun(AWKWARD_ID, 'n1', 'yes')
    await approveRunCall(AWKWARD_ID, { callId: 'c1', allowed: true })
    await cancelRun(AWKWARD_ID)
    expect(post).toHaveBeenCalledWith(`/engine/runs/${AWKWARD_SEGMENT}/answer`, { nodeId: 'n1', value: 'yes' })
    expect(post).toHaveBeenCalledWith(`/engine/runs/${AWKWARD_SEGMENT}/approve`, { callId: 'c1', allowed: true })
    expect(post).toHaveBeenCalledWith(`/engine/runs/${AWKWARD_SEGMENT}/cancel`, {})
  })

  it('enables and dismisses the MCP request it names, and sets the servers of the conversation it names', async () => {
    await enableMcpRequest(AWKWARD_ID)
    await dismissMcpRequest(AWKWARD_ID)
    await setConversationServers(AWKWARD_ID, ['s1'])
    expect(post).toHaveBeenCalledWith(`/mcp/requests/${AWKWARD_SEGMENT}/enable`)
    expect(post).toHaveBeenCalledWith(`/mcp/requests/${AWKWARD_SEGMENT}/dismiss`)
    expect(put).toHaveBeenCalledWith(`/mcp/conversations/${AWKWARD_SEGMENT}/servers`, { servers: ['s1'] })
  })

  it('decides the approval it names', async () => {
    await decideApproval(AWKWARD_ID, 'approved')
    expect(post).toHaveBeenCalledWith(`/pending-approvals/${AWKWARD_SEGMENT}/decide`, { decision: 'approved' })
  })
})
