import { attachmentScope, readAttachments, type AttachableFile } from '../lib/attachments.js';
import { type Request, type Response, Router } from 'express';
import { asyncRoute, type Database, fieldsOf, principalFrom, trimmedText } from '../../platform/index.js';
import type { Conversation, ConversationPicks, MessageChange } from '../lib/conversations.js';
import { aboutBuilds, changedMessage, conversationReach, peopleIn, personMessage, seenWithoutBuilds, seesBuilds, titleFrom, viewedBy } from '../lib/conversations.js';
import { conversationContext } from '../lib/conversation-context.js';
import { unreadIn } from '../lib/room-reads.js';
import { v4 as uuidv4 } from 'uuid';

export interface ConversationsRouterDeps {
  db: Database;
  ownedConversations: (userId: string) => Promise<Conversation[]>;
  ownedTrees?: (userId: string) => Promise<{ id: string; projectIds?: string[] | undefined }[]>;
  ownedProjects?: (userId: string) => Promise<{ id: string }[]>;
  workspaces?: {
    conclude(ownerId: string, conversationId: string): Promise<unknown>;
    state?(conversationId: string): Promise<'none' | 'running' | 'parked'>;
  } | undefined;
  turns?: { settle(conversation: Conversation): Promise<Conversation | undefined> } | undefined;
  posted?: ((ownerId: string, conversationId: string, projectId?: string) => void) | undefined;
  changed?: ((ownerId: string, conversationId: string, projectId?: string) => void) | undefined;
  read?: ((personId: string, conversationId: string, projectId?: string) => void) | undefined;
  binding?: ((ownerId: string, conversationId: string) => Promise<Record<string, string> | undefined>) | undefined;
  attachable?: ((ownerId: string, fileId: string) => Promise<AttachableFile | undefined>) | undefined;
}

const userOf = (req: Request): { id: string; email: string } => (req as unknown as { user: { id: string; email: string } }).user;

export function conversationsRouter(deps: ConversationsRouterDeps): Router {
  const { db } = deps;
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    const mine = await deps.ownedConversations(userOf(req).id);
    res.json(mine
      .map(({ messages, ...rest }) => ({ ...rest, messageCount: messages.length }))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')));
  }));

  router.get('/:id/workspace', asyncRoute(async (req, res) => {
    const conversation = (await deps.ownedConversations(userOf(req).id)).find((entry) => entry.id === String(req.params.id));
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
    if (!deps.workspaces?.state) return res.status(404).json({ error: 'This server keeps no conversation workspaces' });
    return res.json({ state: await deps.workspaces.state(conversation.id) });
  }));

  router.get('/:id/context', asyncRoute(async (req, res) => {
    const userId = userOf(req).id;
    const conversation = (await deps.ownedConversations(userId)).find((entry) => entry.id === String(req.params.id));
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
    return res.json(conversationContext(await deps.binding?.(userId, conversation.id)));
  }));

  const reachedFor = async (req: Request, res: Response, action: 'see' | 'message') => {
    const principal = principalFrom(req);
    const projects = await db.projects.getProjects();
    const reached = conversationReach(await db.engine.getConversations(), projects, principal, String(req.params.id), action);
    if ('found' in reached) return { principal, projects, found: reached.found };
    res.status(reached.status).json({ error: reached.error });
    return undefined;
  };

  router.get('/:id', asyncRoute(async (req, res) => {
    const reached = await reachedFor(req, res, 'see');
    if (!reached) return;
    const { principal, projects, found } = reached;
    const whole = deps.turns ? await deps.turns.settle(found) : found;
    if (!whole) return res.status(404).json({ error: 'No such conversation' });
    const settled = seesBuilds(principal, whole, projects)
      ? whole
      : seenWithoutBuilds(whole, whole.liveTurn !== undefined && await db.engine.turnAboutBuilds(whole.liveTurn.runId));
    const names: Record<string, string> = {};
    for (const id of peopleIn(settled.messages)) {
      const person = id === principal.id ? undefined : await db.accounts.getUserById(id);
      if (person?.email) names[id] = person.email;
    }
    return res.json(viewedBy(settled, principal.id, names));
  }));

  router.post('/', asyncRoute(async (req, res) => {
    const userId = userOf(req).id;
    const body = fieldsOf(req.body);
    const treeId = trimmedText(body.treeId);
    const projectId = trimmedText(body.projectId);
    if (treeId && projectId) return res.status(400).json({ error: 'A conversation is about a tree or a project, not both' });
    const tree = treeId && deps.ownedTrees ? (await deps.ownedTrees(userId)).find((held) => held.id === treeId) : undefined;
    if (treeId && !tree) return res.status(404).json({ error: 'No such tree' });
    if (projectId) {
      const projects = deps.ownedProjects ? await deps.ownedProjects(userId) : [];
      if (!projects.some((project) => project.id === projectId)) return res.status(404).json({ error: 'No such project' });
    }
    const roomOf = projectId ?? tree?.projectIds?.[0];
    const now = new Date().toISOString();
    const conversation: Conversation = {
      id: uuidv4(),
      ownerId: userId,
      title: titleFrom(String(body.title ?? '')),
      ...(treeId ? { treeId } : {}),
      ...(roomOf ? { projectId: roomOf } : {}),
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    await db.engine.saveConversation(conversation);
    res.json(conversation);
  }));

  router.post('/:id/read', asyncRoute(async (req, res) => {
    const reached = await reachedFor(req, res, 'see');
    if (!reached) return;
    const { principal, projects, found } = reached;
    const upTo = trimmedText(fieldsOf(req.body).upTo);
    const through = upTo === undefined ? 0 : found.messages.findIndex((message) => message.id === upTo) + 1;
    if (upTo !== undefined && through === 0) return res.status(404).json({ error: 'No such message' });
    const at = new Date().toISOString();
    const before = await db.engine.markRoomRead({ personId: principal.id, conversationId: found.id, through, at });
    if (!before || through > before.through) deps.read?.(principal.id, found.id, found.projectId);
    if (!before) return res.json({});
    const reader = { id: principal.id, email: userOf(req).email, owner: found.ownerId === principal.id, seesBuilds: seesBuilds(principal, found, projects) };
    const missed = unreadIn(found.messages.slice(0, through), before, reader);
    const first = missed[0]?.id;
    return res.json(first ? { since: { at: before.seenAt, messageId: first, messages: missed.length } } : {});
  }));

  router.post('/:id/messages', asyncRoute(async (req, res) => {
    const reached = await reachedFor(req, res, 'message');
    if (!reached) return;
    const { principal, projects, found } = reached;
    const scope = attachmentScope(found, principal.id, projects);
    if (!scope) return res.status(404).json({ error: 'No such conversation' });
    if (found.kind !== 'channel') return res.status(409).json({ error: 'Only a project\'s channel takes messages without a turn; this conversation answers every message' });
    const body = fieldsOf(req.body);
    const find = deps.attachable;
    const attached = await readAttachments(body.attachments, find ? (fileId) => find(found.ownerId, fileId) : undefined, scope.projects, scope.onlyIn);
    if (!attached.ok) return res.status(400).json({ error: attached.why });
    const message = personMessage(principal.id, String(body.content ?? ''), new Date().toISOString(), attached.attachments);
    if ('problem' in message) return res.status(400).json({ error: message.problem });
    if (!(await db.engine.appendMessage(found.ownerId, found.id, message))) return res.status(404).json({ error: 'No such conversation' });
    deps.posted?.(found.ownerId, found.id, found.projectId);
    return res.status(201).json({ message });
  }));

  const changing = async (req: Request, res: Response, change: (personId: string) => MessageChange): Promise<Response | undefined> => {
    const reached = await reachedFor(req, res, 'message');
    if (!reached) return undefined;
    const { principal, projects, found } = reached;
    const messageId = String(req.params.messageId);
    const message = found.messages.find((held) => held.id !== undefined && held.id === messageId);
    if (!message || (aboutBuilds(message) && !seesBuilds(principal, found, projects))) return res.status(404).json({ error: 'No such message' });
    const asked = change(principal.id);
    const next = changedMessage(message, asked);
    if ('status' in next) return res.status(next.status).json({ error: next.error });
    if (next === message) return res.json({ success: true });
    const kept = await db.engine.changeMessage(found.ownerId, found.id, messageId, asked.kind === 'edit' ? { ...asked, content: next.content } : asked);
    if (!kept) return res.status(409).json({ error: 'That message changed while you were changing it. Read it again.' });
    deps.changed?.(found.ownerId, found.id, found.projectId);
    return res.json({ success: true });
  };

  router.put('/:id/messages/:messageId/reactions/:emoji', asyncRoute((req, res) => changing(req, res, (by) => ({ kind: 'react', emoji: String(req.params.emoji), by }))));

  router.delete('/:id/messages/:messageId/reactions/:emoji', asyncRoute((req, res) => changing(req, res, (by) => ({ kind: 'unreact', emoji: String(req.params.emoji), by }))));

  router.patch('/:id/messages/:messageId', asyncRoute((req, res) => changing(req, res, (by) => ({ kind: 'edit', by, content: String(fieldsOf(req.body).content ?? ''), at: new Date().toISOString() }))));

  router.delete('/:id/messages/:messageId', asyncRoute((req, res) => changing(req, res, (by) => ({ kind: 'delete', by, at: new Date().toISOString() }))));

  router.delete('/:id', asyncRoute(async (req, res) => {
    const found = (await deps.ownedConversations(userOf(req).id)).find((c) => c.id === req.params.id);
    if (!found) return res.status(404).json({ error: 'No such conversation' });
    await deps.workspaces?.conclude(userOf(req).id, found.id);
    await db.engine.deleteConversation(found.id);
    res.json({ success: true });
  }));

  router.patch('/:id', asyncRoute(async (req, res) => {
    const userId = userOf(req).id;
    const found = (await deps.ownedConversations(userId)).find((c) => c.id === req.params.id);
    if (!found) return res.status(404).json({ error: 'No such conversation' });
    const body = fieldsOf(req.body);
    const modelId = trimmedText(body.modelId);
    const modelReach = body.modelReach === 'handoffs' || body.modelReach === 'chat' ? body.modelReach : undefined;
    const agentSlug = trimmedText(body.agentSlug);
    const picks: ConversationPicks = {
      ...(modelId || body.modelId === null ? { modelId } : {}),
      ...(modelReach || body.modelReach === null ? { modelReach } : {}),
      ...(agentSlug || body.agentSlug === null ? { agentSlug } : {}),
    };
    if (!Object.keys(picks).length) return res.status(400).json({ error: 'Nothing to update' });
    const kept = await db.engine.changeConversation(userId, found.id, { ...picks, updatedAt: new Date().toISOString() });
    if (!kept) return res.status(404).json({ error: 'No such conversation' });
    return res.json(kept);
  }));

  return router;
}
