import { attachmentScope, readAttachments, type AttachableFile } from '../lib/attachments.js';
import { type Request, type Response, Router } from 'express';
import { asyncRoute, type Database, fieldsOf, principalFrom, trimmedText } from '../../platform/index.js';
import type { Conversation, MessageChange } from '../lib/conversations.js';
import { changedMessage, conversationReach, peopleIn, personMessage, seesBuilds, titleFrom, viewedBy, withoutBuilds } from '../lib/conversations.js';
import { conversationContext } from '../lib/conversation-context.js';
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
  turns?: { settle(conversation: Conversation): Promise<Conversation> } | undefined;
  posted?: ((ownerId: string, conversationId: string, projectId?: string) => void) | undefined;
  changed?: ((ownerId: string, conversationId: string, projectId?: string) => void) | undefined;
  binding?: ((ownerId: string, conversationId: string) => Promise<Record<string, string> | undefined>) | undefined;
  attachable?: ((ownerId: string, fileId: string) => Promise<AttachableFile | undefined>) | undefined;
}

const userOf = (req: Request): { id: string } => (req as unknown as { user: { id: string } }).user;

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

  router.get('/:id', asyncRoute(async (req, res) => {
    const principal = principalFrom(req);
    const projects = await db.projects.getProjects();
    const reached = conversationReach(await db.engine.getConversations(), projects, principal, String(req.params.id), 'see');
    if (!('found' in reached)) return res.status(reached.status).json({ error: reached.error });
    const { found } = reached;
    const whole = deps.turns ? await deps.turns.settle(found) : found;
    const settled = seesBuilds(principal, whole, projects) ? whole : { ...whole, messages: withoutBuilds(whole.messages) };
    const names: Record<string, string> = {};
    for (const id of peopleIn(settled.messages)) {
      const person = id === principal.id ? undefined : await db.accounts.getUserById(id);
      if (person?.email) names[id] = person.email;
    }
    res.json(viewedBy(settled, principal.id, names));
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

  router.post('/:id/messages', asyncRoute(async (req, res) => {
    const principal = principalFrom(req);
    const projects = await db.projects.getProjects();
    const reached = conversationReach(await db.engine.getConversations(), projects, principal, String(req.params.id), 'message');
    if (!('found' in reached)) return res.status(reached.status).json({ error: reached.error });
    const { found } = reached;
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

  const changing = async (req: Request, res: Response, change: (personId: string) => MessageChange): Promise<Response> => {
    const principal = principalFrom(req);
    const reached = conversationReach(await db.engine.getConversations(), await db.projects.getProjects(), principal, String(req.params.id), 'message');
    if (!('found' in reached)) return res.status(reached.status).json({ error: reached.error });
    const { found } = reached;
    const messageId = String(req.params.messageId);
    const message = found.messages.find((held) => held.id !== undefined && held.id === messageId);
    if (!message) return res.status(404).json({ error: 'No such message' });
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
    const next: Conversation = { ...found };
    let changed = false;
    const modelId = trimmedText(body.modelId);
    if (modelId) {
      next.modelId = modelId;
      changed = true;
    } else if (body.modelId === null) {
      delete next.modelId;
      changed = true;
    }
    if (body.modelReach === 'handoffs' || body.modelReach === 'chat') {
      next.modelReach = body.modelReach;
      changed = true;
    } else if (body.modelReach === null) {
      delete next.modelReach;
      changed = true;
    }
    const agentSlug = trimmedText(body.agentSlug);
    if (agentSlug) {
      next.agentSlug = agentSlug;
      changed = true;
    } else if (body.agentSlug === null) {
      delete next.agentSlug;
      changed = true;
    }
    if (!changed) return res.status(400).json({ error: 'Nothing to update' });
    next.updatedAt = new Date().toISOString();
    await db.engine.saveConversation(next);
    res.json(next);
  }));

  return router;
}
