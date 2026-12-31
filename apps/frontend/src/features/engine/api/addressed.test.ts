import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'put', 'patch', 'delete'))
import type { GroupDefinition, Procedure } from '@koala/agent-engine/procedure'
import { applyAction, getActionProgress, rejectAction } from './actions'
import { deleteAgent, getAgent, restoreAgent, saveAgent, type Agent } from './agents'
import { compareVersions, listVersions, openVersion } from './definition-versions'
import { setAgentAutoMode, setConversationAutoMode, setTreeAutoMode } from './auto-mode'
import {
  deleteChatConversation, deleteMessage, editMessage, getChatConversation, getConversationContext, markRoomRead, patchChatConversation, reactToMessage, unreactToMessage,
} from './chat-pack'
import { readDocument } from './documents'
import {
  acceptTask, answerRun, approveRunCall, askKoalaIn, cancelRun, deleteExtension, dropTask, getRunUsed, listRunTraces, publishOperation, removeOperation,
  setExtensionEnabled, updateExtension,
} from './engine'
import { deleteEngineTool, saveEngineTool, type EngineTool } from './engineTools'
import { captureMcpServer, dismissMcpRequest, enableMcpRequest, removeMcpServer, saveMcpServer, setConversationServers } from './mcp'
import { decideApproval } from './pending-approvals'
import { dismissSignal, retireFromSignal } from './poisoning'
import { deleteProcedure, getProcedure, getTrackRecords, restoreProcedure, saveProcedure } from './procedures'
import { readRunsUnder } from './turns'
import { removeDependency, saveDependency, type WorkspaceDependency } from './workspaceDependencies'
import { api } from '../../../api/client'
import { itAddresses } from '../../../test/addressed'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const verbs = answeringApi(api)
const { get, post, put, patch, delete: del } = verbs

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

const AGENT_SENT = { slug: AWKWARD_ID, name: 'n', prompt: 'p' }
const FROM = { params: { from: 'c1' } }
const AGENT = { ...AGENT_SENT, contentName: 'c1', mine: true, image: { state: 'ready', reference: 'r' } } as unknown as Agent
const TOOL_SENT = { name: AWKWARD_ID, summary: 's' }
const TOOL = { ...TOOL_SENT, mine: true, grantedTo: ['koala'] } as unknown as EngineTool
const PROCEDURE = { id: AWKWARD_ID, title: 't' } as unknown as Procedure
const DEPENDENCY = { name: AWKWARD_ID, summary: 's', provides: [], install: [] } satisfies WorkspaceDependency
const GROUP = { id: 'g' } as unknown as GroupDefinition
const EXTENSION = `/engine/extensions/${AWKWARD_SEGMENT}`
const MESSAGE = `/conversations/${AWKWARD_SEGMENT}/messages/${AWKWARD_SEGMENT}`

describe('the engine\'s catalogue and settings, changed by a name whatever it carries', () => {
  itAddresses(verbs, [
    { does: 'reads the agent it names', call: () => getAgent(AWKWARD_ID), verb: 'get', sent: [`/agents/${AWKWARD_SEGMENT}`], answer: { agent: AGENT }, gives: AGENT },
    { does: 'saves the agent it names without what only the page knows, saying which contents it was made from', call: () => saveAgent(AGENT), verb: 'put', sent: [`/agents/${AWKWARD_SEGMENT}`, AGENT_SENT, FROM], answer: { agent: AGENT }, gives: AGENT },
    { does: 'lists the versions of the agent it names', call: () => listVersions('agent', AWKWARD_ID), verb: 'get', sent: [`/agents/${AWKWARD_SEGMENT}/versions`], answer: { versions: [] }, gives: [] },
    { does: 'lists the versions of the procedure it names', call: () => listVersions('procedure', AWKWARD_ID), verb: 'get', sent: [`/procedures/${AWKWARD_SEGMENT}/versions`], answer: { versions: [] }, gives: [] },
    { does: 'opens the version it names', call: () => openVersion('procedure', AWKWARD_ID, AWKWARD_ID), verb: 'get', sent: [`/procedures/${AWKWARD_SEGMENT}/versions/${AWKWARD_SEGMENT}`] },
    { does: 'compares the two versions it names', call: () => compareVersions('agent', AWKWARD_ID, '1', '2'), verb: 'get', sent: [`/agents/${AWKWARD_SEGMENT}/versions/compare`, { params: { before: '1', after: '2' } }] },
    { does: 'restores the version it names of an agent', call: () => restoreAgent(AWKWARD_ID, AWKWARD_ID, 'c1'), verb: 'post', sent: [`/agents/${AWKWARD_SEGMENT}/versions/${AWKWARD_SEGMENT}/restore`, {}, FROM], answer: { agent: AGENT }, gives: AGENT },
    { does: 'restores the version it names of a procedure', call: () => restoreProcedure(AWKWARD_ID, AWKWARD_ID, 'c1'), verb: 'post', sent: [`/procedures/${AWKWARD_SEGMENT}/versions/${AWKWARD_SEGMENT}/restore`, {}, { ...FROM, validateStatus: expect.any(Function) as unknown }], answer: { procedure: PROCEDURE, contentName: 'c2', problems: [] }, gives: { saved: true, procedure: PROCEDURE, contentName: 'c2', problems: [] } },
    { does: 'removes the agent it names', call: () => deleteAgent(AWKWARD_ID), verb: 'delete', sent: [`/agents/${AWKWARD_SEGMENT}`] },
    { does: 'turns auto mode on for the agent it names', call: () => setAgentAutoMode(AWKWARD_ID, true), verb: 'put', sent: [`/auto-mode/agents/${AWKWARD_SEGMENT}`, { on: true }], answer: { agents: [AWKWARD_ID] }, gives: [AWKWARD_ID] },
    { does: 'turns auto mode off for the conversation it names', call: () => setConversationAutoMode(AWKWARD_ID, false), verb: 'put', sent: [`/auto-mode/conversations/${AWKWARD_SEGMENT}`, { on: false }], answer: { autoMode: false }, gives: false },
    { does: 'turns auto mode on for the tree it names', call: () => setTreeAutoMode(AWKWARD_ID, true), verb: 'put', sent: [`/auto-mode/trees/${AWKWARD_SEGMENT}`, { on: true }], answer: { autoMode: true }, gives: true },
    { does: 'reads what the conversation it names was told', call: () => getConversationContext(AWKWARD_ID), verb: 'get', sent: [`/conversations/${AWKWARD_SEGMENT}/context`], answer: { text: 't' }, gives: { text: 't' } },
    { does: 'marks the room it names read up to the message', call: () => markRoomRead(AWKWARD_ID, 'm1'), verb: 'post', sent: [`/conversations/${AWKWARD_SEGMENT}/read`, { upTo: 'm1' }], answer: { since: { at: 'then', messageId: 'm0', messages: 2 } }, gives: { at: 'then', messageId: 'm0', messages: 2 } },
    { does: 'marks the whole room it names read', call: () => markRoomRead(AWKWARD_ID), verb: 'post', sent: [`/conversations/${AWKWARD_SEGMENT}/read`, {}], answer: {}, gives: undefined },
    { does: 'reacts to the message it names', call: () => reactToMessage(AWKWARD_ID, AWKWARD_ID, '👍'), verb: 'put', sent: [`${MESSAGE}/reactions/${encodeURIComponent('👍')}`, {}], gives: undefined },
    { does: 'takes a reaction to the message it names back', call: () => unreactToMessage(AWKWARD_ID, AWKWARD_ID, '👍'), verb: 'delete', sent: [`${MESSAGE}/reactions/${encodeURIComponent('👍')}`], gives: undefined },
    { does: 'edits the message it names', call: () => editMessage(AWKWARD_ID, AWKWARD_ID, 'better'), verb: 'patch', sent: [MESSAGE, { content: 'better' }], gives: undefined },
    { does: 'removes the message it names', call: () => deleteMessage(AWKWARD_ID, AWKWARD_ID), verb: 'delete', sent: [MESSAGE], gives: undefined },
    { does: 'asks Koala in the conversation it names, under a message id of its own', call: () => askKoalaIn(AWKWARD_ID, 'hi'), verb: 'post', sent: ['/engine/runs', { agent: 'koala', message: 'hi', inputs: { conversationId: AWKWARD_ID }, conversationId: AWKWARD_ID, messageId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown }], answer: { runId: 'r' }, gives: { runId: 'r' } },
    { does: 'reads what each step of the run it names did', call: () => listRunTraces(AWKWARD_ID), verb: 'get', sent: [`/engine/runs/${AWKWARD_SEGMENT}/traces`], answer: { traces: [{ nodeId: 'n' }] }, gives: [{ nodeId: 'n' }] },
    { does: 'reads the versions the run it names used', call: () => getRunUsed(AWKWARD_ID), verb: 'get', sent: [`/engine/runs/${AWKWARD_SEGMENT}/used`], answer: { used: { agents: [], tools: [], servers: [] } }, gives: { agents: [], tools: [], servers: [] } },
    { does: 'opens a document of the workspace it names on main', call: () => readDocument({ workspace: AWKWARD_ID, path: 'a b.md' }), verb: 'get', sent: [`/documents/${AWKWARD_SEGMENT}`, { params: { path: 'a b.md' } }] },
    { does: 'opens a document of the workspace it names at a commit', call: () => readDocument({ workspace: AWKWARD_ID, path: 'a.md', at: 'c1' }), verb: 'get', sent: [`/documents/${AWKWARD_SEGMENT}`, { params: { path: 'a.md', at: 'c1' } }] },
    { does: 'enables the extension it names', call: () => setExtensionEnabled(AWKWARD_ID, true), verb: 'put', sent: [`${EXTENSION}/enabled`, { enabled: true }], answer: [], gives: [] },
    { does: 'changes the extension it names', call: () => updateExtension(AWKWARD_ID, { title: 't' }), verb: 'put', sent: [EXTENSION, { title: 't' }] },
    { does: 'removes the extension it names', call: () => deleteExtension(AWKWARD_ID), verb: 'delete', sent: [EXTENSION] },
    { does: 'publishes an operation into the extension it names', call: () => publishOperation(AWKWARD_ID, 'op', GROUP), verb: 'post', sent: [`${EXTENSION}/operations`, { name: 'op', group: GROUP }], answer: { id: 'op', version: 2, moved: [] }, gives: { id: 'op', version: 2, moved: [] } },
    { does: 'removes the operation it names from the extension it names', call: () => removeOperation(AWKWARD_ID, AWKWARD_ID), verb: 'delete', sent: [`${EXTENSION}/operations/${AWKWARD_SEGMENT}`] },
    { does: 'saves the tool it names without what only the page knows', call: () => saveEngineTool(TOOL), verb: 'put', sent: [`/engine-tools/${AWKWARD_SEGMENT}`, TOOL_SENT] },
    { does: 'removes the tool it names', call: () => deleteEngineTool(AWKWARD_ID), verb: 'delete', sent: [`/engine-tools/${AWKWARD_SEGMENT}`] },
    { does: 'changes the MCP server it names', call: () => saveMcpServer(AWKWARD_ID, { summary: 's' }), verb: 'put', sent: [`/mcp/catalogue/${AWKWARD_SEGMENT}`, { summary: 's' }] },
    { does: 'captures the MCP server it names', call: () => captureMcpServer(AWKWARD_ID), verb: 'post', sent: [`/mcp/catalogue/${AWKWARD_SEGMENT}/capture`] },
    { does: 'removes the MCP server it names', call: () => removeMcpServer(AWKWARD_ID), verb: 'delete', sent: [`/mcp/catalogue/${AWKWARD_SEGMENT}`], answer: { removed: true }, gives: { removed: true } },
    { does: 'dismisses the signal it names', call: () => dismissSignal(AWKWARD_ID), verb: 'post', sent: [`/poisoning/${AWKWARD_SEGMENT}/dismiss`, {}] },
    { does: 'dismisses the signal it names with why', call: () => dismissSignal(AWKWARD_ID, 'a test page'), verb: 'post', sent: [`/poisoning/${AWKWARD_SEGMENT}/dismiss`, { because: 'a test page' }] },
    { does: 'retires what the signal it names came from', call: () => retireFromSignal(AWKWARD_ID, 'source'), verb: 'post', sent: [`/poisoning/${AWKWARD_SEGMENT}/retire`, { scope: 'source' }] },
    { does: 'reads the procedure it names', call: () => getProcedure(AWKWARD_ID), verb: 'get', sent: [`/procedures/${AWKWARD_SEGMENT}`], answer: { procedure: PROCEDURE, mine: true }, gives: { procedure: PROCEDURE, mine: true } },
    { does: 'saves the procedure it names', call: () => saveProcedure(PROCEDURE), verb: 'put', sent: [`/procedures/${AWKWARD_SEGMENT}`, PROCEDURE, { validateStatus: expect.any(Function) as unknown }], answer: { procedure: PROCEDURE, contentName: 'c1', problems: [] }, gives: { saved: true, procedure: PROCEDURE, contentName: 'c1', problems: [] } },
    { does: 'removes the procedure it names', call: () => deleteProcedure(AWKWARD_ID), verb: 'delete', sent: [`/procedures/${AWKWARD_SEGMENT}`] },
    { does: 'reads the track record of the procedure it names', call: () => getTrackRecords(AWKWARD_ID), verb: 'get', sent: [`/procedures/${AWKWARD_SEGMENT}/track-record`], answer: { records: [] }, gives: [] },
    { does: 'reads the runs under a node of the turn it names', call: () => readRunsUnder(AWKWARD_ID, 3, 'n1'), verb: 'get', sent: [`/turns/${AWKWARD_SEGMENT}`, { params: { after: 3, under: 'n1' } }], answer: { entries: [], through: 3 }, gives: { entries: [], through: 3 } },
    { does: 'saves the dependency it names', call: () => saveDependency(DEPENDENCY), verb: 'put', sent: [`/workspace-dependencies/${AWKWARD_SEGMENT}`, DEPENDENCY], answer: { dependency: DEPENDENCY }, gives: DEPENDENCY },
    { does: 'removes the dependency it names', call: () => removeDependency(AWKWARD_ID), verb: 'delete', sent: [`/workspace-dependencies/${AWKWARD_SEGMENT}`] },
  ])

  it('says a procedure the server refused was not saved, with the problems it found', async () => {
    const problems = [{ path: 'steps', message: 'empty' }]
    put.mockResolvedValue({ status: 400, data: { problems } })
    await expect(saveProcedure(PROCEDURE)).resolves.toEqual({ saved: false, problems })
    const [, , config] = put.mock.calls[0] as [string, unknown, { validateStatus: (status: number) => boolean }]
    expect([200, 400, 404, 409, 500].map(config.validateStatus)).toEqual([true, true, false, true, false])
  })

  it('says a procedure saved elsewhere since was not saved, with what was saved since', async () => {
    const movedOn = { error: 'saved again', newest: { number: 5, name: 'c5', mine: true }, since: [] }
    put.mockResolvedValue({ status: 409, data: movedOn })
    await expect(saveProcedure(PROCEDURE, 'c1')).resolves.toEqual({ saved: false, problems: [], movedOn })
  })
})
