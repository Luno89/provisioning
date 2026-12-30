import { describe, expect, expectTypeOf, it } from 'vitest'
import type { StoredNodeTrace } from '../../../../../backend/src/engine/lib/run-traces'
import { type StartedRun, type StoredTrace, answerRun, cancelRun, chatModelOf, listEngineAgents, listRunEndings, listRunTraces, startRun, getRunUsed, type UsedByRun } from './engine'
import type { UsedByRun as BackendUsedByRun } from '../../../../../backend/src/engine/services/RunCopies'
import { type ChatConversation, type MessageReaction, createChatConversation, deleteChatConversation, deleteMessage, editMessage, getChatConversation, getConversationContext, listChatConversations, patchChatConversation, reactToMessage, unreactToMessage } from './chat-pack'
import { startBackend } from '../../../test/backend/site'
import { DATA_KEY, machinesOf, type Machines } from '../../../test/backend/machines'
import { ModelService, NO_MODELS } from '../../../../../backend/src/models/services/ModelService'
import type { AppService } from '../../../../../backend/src/infrastructure/services/AppService'
import { engineRouter } from '../../../../../backend/src/engine/routes/engine'
import { conversationsRouter } from '../../../../../backend/src/engine/routes/conversations'
import { ApprovalService } from '../../../../../backend/src/engine/services/ApprovalService'
import { ConversationTurnService } from '../../../../../backend/src/engine/services/ConversationTurnService'
import { extensionServiceFor } from '../../../../../backend/src/engine/services/ExtensionService'
import { createRunStarter, type StartedRun as BackendStartedRun, type WorkflowStarter } from '../../../../../backend/src/engine-host/registries/run-starter'
import { createStoredAgentRegistry } from '../../../../../backend/src/engine-host/registries/registry'
import { directoryFromDatabase } from '../../../../../backend/src/engine-host/registries/agent-directory'
import { notifyConversationMessage } from '../../../../../backend/src/engine-host/temporal/stream-worker'
import { conversationBinding, conversationBound } from '../../../../../backend/src/engine-host/conversation-binding'
import { accountDefaultOf } from '../../../../../backend/src/machines/lib/machine-runs'
import { isOneEmoji, type ConversationSeen, type ReactionSeen } from '../../../../../backend/src/engine/lib/conversations'
import { EMOJI } from '../../../shared/lib/emoji'
import type { Wire } from '../../../test/backend/wire'
import type { RevokedBecause as BackendRevokedBecause } from '../../../../../backend/src/platform/lib/revocations'
import type { RevokedBecause } from '../lib/run-endings'
import { RUN_AGENT_MEMO, RUN_CONVERSATION_MEMO, RUN_ID_MEMO, workflowOfRun } from '../../../../../backend/src/engine-host/temporal/contracts'
import { anyOf, containing, objectWith } from '../../../../../backend/src/platform/lib/test-matchers'
import { copiesIn, runsActingAsTheirOwner } from '../../../../../backend/src/engine/testing/run-grants'

interface Started { workflowType: string; workflowId: string; taskQueue: string; args: unknown[]; owner: string; memo: Record<string, unknown> }

const started: Started[] = []
const engine: { reachable: boolean } = { reachable: true }
let side: Machines | undefined

const backend = await startBackend(async ({ api, db, ...site }) => {
  side = await machinesOf({ api, db, ...site })
  const machines = side.machines
  const extensions = extensionServiceFor(db)
  const copies = copiesIn(db.engine)
  const registry = createStoredAgentRegistry({
    agents: directoryFromDatabase(db, { hidden: (ownerId) => extensions.hidden(ownerId) }),
    procedures: { list: (ownerId) => db.engine.getProcedures(ownerId) },
    hidden: (ownerId) => extensions.hidden(ownerId),
    published: (ownerId) => extensions.groups(ownerId),
    accountDefault: async (ownerId) => accountDefaultOf(await db.accounts.getUserById(ownerId)),
  })
  const turns = new ConversationTurnService({ store: db.engine, log: db.engine, running: async () => true, posted: notifyConversationMessage(site.io) })
  const workflows: WorkflowStarter = {
    start: async (workflowType, options) => {
      started.push({ workflowType, ...options })
      return { workflowId: options.workflowId }
    },
    signal: async () => undefined,
  }
  const runs = createRunStarter({
    ...runsActingAsTheirOwner(),
    copies,
    registry,
    turns,
    workflows: () => (engine.reachable ? workflows : undefined),
    binding: conversationBound(db),
    machines: (ownerId, choice) => machines.choiceProblem(ownerId, choice),
    models: new ModelService(db, { getAll: async () => [] } as unknown as AppService, {} as never, {} as never, { read: async () => undefined }, DATA_KEY),
  })
  api.use('/engine', engineRouter({
    runs,
    conversations: () => db.engine.getConversations(),
    registry,
    approvals: new ApprovalService({ store: db.engine, runs }),
    traces: { list: (ownerId, runId) => db.engine.getRunTraces(ownerId, runId), used: (ownerId, runId) => copies.usedByRun(ownerId, runId) },
    endings: { list: async () => [] },
    extensions,
    projects: () => db.projects.getProjects(),
  }))
  api.use('/conversations', conversationsRouter({
    db,
    ownedConversations: async (userId) => (await db.engine.getConversations()).filter((conversation) => conversation.ownerId === userId),
    ownedTrees: async (userId) => (await db.projects.getTrees()).filter((tree) => tree.ownerId === userId),
    ownedProjects: async (userId) => (await db.projects.getProjects()).filter((project) => project.ownerId === userId),
    workspaces: { conclude: async () => undefined },
    turns,
    binding: conversationBinding(db),
  }))
})

const owner = await backend.signIn()

expectTypeOf<Wire<ConversationSeen>>().toExtend<ChatConversation>()
expectTypeOf<Wire<ReactionSeen>>().toEqualTypeOf<MessageReaction>()

let reactedIn = ''
expectTypeOf<Wire<BackendStartedRun>>().toExtend<StartedRun>()
expectTypeOf<Wire<Pick<StoredNodeTrace, 'procedureContentName' | 'agentContentName' | 'copyContentName'>>>().toEqualTypeOf<Pick<StoredTrace, 'procedureContentName' | 'agentContentName' | 'copyContentName'>>()
expectTypeOf<Wire<BackendUsedByRun>>().toEqualTypeOf<UsedByRun>()
expectTypeOf<BackendRevokedBecause>().toEqualTypeOf<RevokedBecause>()

describe('a chat, as the chat surface asks for it', () => {
  it('lists the agents a chat can run, Koala among them, in the shape the picker reads', async () => {
    const agents = await listEngineAgents()
    const koala = agents.find((agent) => agent.slug === 'koala')
    expect(koala).toMatchObject({ slug: 'koala', name: anyOf(String), loop: anyOf(String), mine: false })
    expect(Array.isArray(koala?.tools)).toBe(true)
    expect(Array.isArray(koala?.canDelegateTo)).toBe(true)
  })

  it('makes a conversation, lists it with its message count, and reads it back', async () => {
    const made = await createChatConversation('About my GPU')
    expect(made).toMatchObject({ id: anyOf(String), title: 'About my GPU', messages: [] })
    expect(await listChatConversations()).toEqual([objectWith({ id: made.id, title: 'About my GPU', messageCount: 0 })])
    expect(await getChatConversation(made.id)).toMatchObject({ id: made.id, title: 'About my GPU' })
  })

  it('pins a model and an agent on the conversation and keeps them', async () => {
    const [conversation] = await listChatConversations()
    const patched = await patchChatConversation(conversation!.id, { modelId: 'tabby-qwen', agentSlug: 'koala', modelReach: 'chat' })
    expect(patched).toMatchObject({ id: conversation!.id, modelId: 'tabby-qwen', agentSlug: 'koala', modelReach: 'chat' })
  })

  it('reads what Koala is handed in an unbound conversation', async () => {
    const [conversation] = await listChatConversations()
    const context = await getConversationContext(conversation!.id)
    expect(context).toEqual({ given: anyOf(Object), text: anyOf(String) })
  })

  it('starts a turn the way the composer sends it, and the run starts on the engine for that conversation', async () => {
    const [conversation] = await listChatConversations()
    const run = await startRun({ agent: 'koala', message: 'Is my GPU busy?', conversationId: conversation!.id, modelId: 'tabby-qwen', modelReach: 'chat' })
    expect(run).toEqual({ runId: anyOf(String), agentSlug: 'koala', loopId: anyOf(String) })
    expect(started.at(-1)).toMatchObject({
      workflowType: 'AgentRunWorkflow',
      workflowId: workflowOfRun(run.runId),
      owner: owner.id,
      memo: { [RUN_ID_MEMO]: run.runId, [RUN_AGENT_MEMO]: 'koala', [RUN_CONVERSATION_MEMO]: conversation!.id },
      args: [objectWith({ inputs: objectWith({ conversationId: conversation!.id, message: 'Is my GPU busy?' }) })],
    })
    const read = await getChatConversation(conversation!.id)
    expect(read?.liveTurn).toMatchObject({ runId: run.runId })
    expect(read?.messages?.at(-1)).toMatchObject({ role: 'user', content: 'Is my GPU busy?', runId: run.runId })
  })

  it('keeps the id the composer gave the message it sent, so the chat shows that message once', async () => {
    const conversation = await createChatConversation('Howdy')
    const run = await startRun({ agent: 'koala', message: 'howdy', conversationId: conversation.id, messageId: 'message-howdy' })
    const read = await getChatConversation(conversation.id)
    expect(read?.messages).toEqual([objectWith({ id: 'message-howdy', role: 'user', content: 'howdy', runId: run.runId })])
  })

  it('says which model a chat runs on: the account default on a machine when nothing is picked, else the pick', async () => {
    const deviceId = await side!.join('studio', (await side!.accounts.createJoinCode(owner.id)).code)
    await side!.agents(deviceId, [{ id: 'agy', title: 'Antigravity', state: 'ready', source: 'found', models: [{ id: 'gemini-3', name: 'Gemini 3' }] }])
    const record = await backend.db.accounts.getUserById(owner.id)
    const onMachine = `machine:${deviceId}:agy:gemini-3`
    await backend.db.accounts.saveUser({ ...record!, defaultModelId: onMachine })
    expect(await chatModelOf('koala')).toEqual({ modelId: onMachine })
    expect(await chatModelOf('koala', `machine:${deviceId}:agy`)).toEqual({ modelId: `machine:${deviceId}:agy` })
    await backend.db.accounts.saveUser(record!)
  })

  it('says why a chat has no model when the account has none to run it on', async () => {
    expect(await chatModelOf('koala')).toEqual({ problem: NO_MODELS })
  })

  it('reads a fresh run\'s traces and endings as empty lists', async () => {
    expect(await listRunTraces('run-none')).toEqual([])
    expect(await listRunEndings(['run-none'])).toEqual([])
    expect(await getRunUsed('run-none')).toBeNull()
  })

  it('reads which versions a run used, as its copy recorded them', async () => {
    const { runId } = await startRun({ agent: 'koala', message: 'hi' })
    const used = await getRunUsed(runId)
    expect(used).toMatchObject({ procedure: { id: 'interactive-chat', name: anyOf(String) }, agent: { id: 'koala', name: anyOf(String) } })
    expect(used?.agents.map((agent) => agent.id)).toContain('research')
  })

  it('refuses a turn with no agent or no message, saying which', async () => {
    await expect(startRun({ agent: '', message: 'hi' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'agent is required' } } })
    await expect(startRun({ agent: 'koala', message: ' ' })).rejects.toMatchObject({ response: { status: 400, data: { error: 'message is required' } } })
  })

  it('answers 404 for an agent that does not exist', async () => {
    await expect(startRun({ agent: 'nobody-at-all', message: 'hi' })).rejects.toMatchObject({ response: { status: 404, data: { error: containing('nobody-at-all') } } })
  })

  it('refuses a turn on a machine that is not connected with MACHINE_UNAVAILABLE and the reason', async () => {
    const deviceId = await side!.join('desk', (await side!.accounts.createJoinCode(owner.id)).code)
    await side!.agents(deviceId, [{ id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found' }])
    const conversation = await createChatConversation('On my machine')
    await expect(startRun({ agent: 'koala', message: 'hi', conversationId: conversation.id, modelId: `machine:${deviceId}:claude-code` }))
      .rejects.toMatchObject({ response: { status: 409, data: { error: 'This run cannot go to that machine: desk is not connected, so Claude Code cannot answer.', code: 'MACHINE_UNAVAILABLE' } } })
  })

  it('starts a turn on a machine whose agent is still being checked, which waits there for the check to end', async () => {
    const deviceId = await side!.join('lab', (await side!.accounts.createJoinCode(owner.id)).code)
    await side!.connect(deviceId)
    await side!.agents(deviceId, [{ id: 'antigravity', title: 'Antigravity', state: 'checking', source: 'found' }])
    const conversation = await createChatConversation('While it is checked')
    const run = await startRun({ agent: 'koala', message: 'hi', conversationId: conversation.id, modelId: `machine:${deviceId}:antigravity` })
    expect(started).toContainEqual(objectWith({ workflowId: workflowOfRun(run.runId) }))
  })

  it('answers 503 while the engine cannot be reached, with the reason', async () => {
    engine.reachable = false
    await expect(startRun({ agent: 'koala', message: 'hi' })).rejects.toMatchObject({ response: { status: 503, data: { error: anyOf(String) } } })
    engine.reachable = true
  })

  it('refuses to answer, approve or cancel a run that is not the person\'s', async () => {
    await expect(answerRun('run-of-nobody', 'ask', 'yes')).rejects.toMatchObject({ response: { status: 404, data: { error: 'You have no run with that id' } } })
    await expect(cancelRun('run-of-nobody')).rejects.toMatchObject({ response: { status: 404 } })
  })

  it('refuses every turn once the account is being removed, since its session ends at once', async () => {
    const record = await backend.db.accounts.getUserById(owner.id)
    await backend.db.accounts.saveUser({ ...record!, removal: { startedAt: new Date().toISOString(), requestedBy: owner.id } })
    await expect(startRun({ agent: 'koala', message: 'hi' })).rejects.toMatchObject({ response: { status: 401 } })
    await backend.db.accounts.saveUser(record!)
  })

  it('reacts to a kept message, changes its words and deletes it, the way a message row asks, and reads each back', async () => {
    const conversation = await createChatConversation('Reactions')
    reactedIn = conversation.id
    await startRun({ agent: 'koala', message: 'ship it friday', conversationId: conversation.id, messageId: 'message-ship' })
    const kept = async () => (await getChatConversation(conversation.id))?.messages?.[0]

    await reactToMessage(conversation.id, 'message-ship', '👍')
    await reactToMessage(conversation.id, 'message-ship', '👍')
    expect(await kept()).toMatchObject({ id: 'message-ship', content: 'ship it friday', reactions: [{ emoji: '👍', count: 1, mine: true, names: [] }] })
    await expect(reactToMessage(conversation.id, 'message-ship', 'thumbsup')).rejects.toMatchObject({ response: { status: 400, data: { error: 'A reaction is one emoji.' } } })
    await expect(reactToMessage(conversation.id, 'no-such-message', '👍')).rejects.toMatchObject({ response: { status: 404, data: { error: 'No such message' } } })
    await unreactToMessage(conversation.id, 'message-ship', '👍')
    expect(await kept()).not.toHaveProperty('reactions')

    await editMessage(conversation.id, 'message-ship', 'ship it monday')
    expect(await kept()).toMatchObject({ id: 'message-ship', content: 'ship it monday', editedAt: anyOf(String) })

    await reactToMessage(conversation.id, 'message-ship', '🎉')
    await deleteMessage(conversation.id, 'message-ship')
    const gone = await kept()
    expect(gone).toMatchObject({ id: 'message-ship', role: 'user', content: '', deletedAt: anyOf(String) })
    expect(gone).not.toHaveProperty('reactions')
    expect(gone).not.toHaveProperty('editedAt')
    await expect(editMessage(conversation.id, 'message-ship', 'back')).rejects.toMatchObject({ response: { status: 409, data: { error: 'That message was deleted.' } } })
    await expect(reactToMessage(conversation.id, 'message-ship', '👍')).rejects.toMatchObject({ response: { status: 409 } })
  })

  it('takes every emoji the pickers offer as a reaction', () => {
    for (const emoji of EMOJI.flatMap((group) => group.emoji)) expect(isOneEmoji(emoji), emoji).toBe(true)
  })

  it('deletes a conversation, after which it is gone', async () => {
    const conversation = await createChatConversation('Throwaway')
    await deleteChatConversation(conversation.id)
    await expect(getChatConversation(conversation.id)).rejects.toMatchObject({ response: { status: 404 } })
  })

  it('shows another person none of the first person\'s conversations', async () => {
    await backend.signInAnother('second@koala.test')
    expect(await listChatConversations()).toEqual([])
  })

  it('lets another person neither react to, change nor delete a message in the first person\'s conversation', async () => {
    const refused = { response: { status: 404, data: { error: 'No such conversation' } } }
    await expect(reactToMessage(reactedIn, 'message-ship', '👍')).rejects.toMatchObject(refused)
    await expect(unreactToMessage(reactedIn, 'message-ship', '👍')).rejects.toMatchObject(refused)
    await expect(editMessage(reactedIn, 'message-ship', 'theirs now')).rejects.toMatchObject(refused)
    await expect(deleteMessage(reactedIn, 'message-ship')).rejects.toMatchObject(refused)
  })
})
