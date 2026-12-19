import { Router, type Request, type Response } from 'express';
import { asyncRoute } from '../../platform/index.js';
import { reachedIn } from './reached.js';
import type { Conversation } from '../../engine/index.js';
import type { ProjectChannelService } from '../services/ProjectChannelService.js';
import type { ProjectReach } from '../lib/project-reach.js';

export interface ProjectChannelRouterDeps {
  channels: Pick<ProjectChannelService, 'ensure'>;
  conversations: (ownerId: string) => Promise<Conversation[]>;
  projectReach: ProjectReach;
}

export function projectChannelRouter(deps: ProjectChannelRouterDeps): Router {
  const router = Router();

  router.get('/:id/channel', asyncRoute(async (req: Request, res: Response) => {
    const project = await reachedIn(deps.projectReach)(req, res, 'see');
    if (!project) return;
    const channel = await deps.channels.ensure(project);
    if (!channel) return res.status(409).json({ error: 'The project has no owner, so it has no channel' });
    const threads = (await deps.conversations(channel.ownerId))
      .filter((conversation) => conversation.id !== channel.id && conversation.kind !== 'item' && (conversation.projectId === project.id || (channel.treeId && conversation.treeId === channel.treeId)))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
      .map((conversation) => ({ id: conversation.id, title: conversation.title, updatedAt: conversation.updatedAt, messageCount: conversation.messages.length }));
    return res.json({ channel: { id: channel.id, title: channel.title }, threads });
  }));

  return router;
}
