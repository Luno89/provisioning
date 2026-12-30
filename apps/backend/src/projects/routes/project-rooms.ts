import { Router, type Request, type Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { asyncRoute, fieldsOf, principalFrom, trimmedText, type Database } from '../../platform/index.js';
import { reachedIn } from './reached.js';
import { roomsOf } from '../lib/project-rooms.js';
import type { ProjectChannelService } from '../services/ProjectChannelService.js';
import type { ProjectReach } from '../lib/project-reach.js';

export interface ProjectRoomsRouterDeps {
  channels: Pick<ProjectChannelService, 'ensure'>;
  db: { engine: Pick<Database['engine'], 'getConversations' | 'saveConversation'>; projects: Pick<Database['projects'], 'getTrees'> };
  projectReach: ProjectReach;
}

export function projectRoomsRouter(deps: ProjectRoomsRouterDeps): Router {
  const router = Router();

  router.get('/:id/rooms', asyncRoute(async (req: Request, res: Response) => {
    const project = await reachedIn(deps.projectReach)(req, res, 'see');
    if (!project) return;
    const channel = await deps.channels.ensure(project);
    if (!channel) return res.status(409).json({ error: 'The project has no owner, so it has no rooms' });
    const [conversations, trees] = await Promise.all([deps.db.engine.getConversations(), deps.db.projects.getTrees()]);
    return res.json(roomsOf({
      project,
      general: { id: channel.id, title: channel.title },
      owner: principalFrom(req).id === project.ownerId,
      trees,
      conversations,
    }));
  }));

  router.post('/:id/rooms', asyncRoute(async (req: Request, res: Response) => {
    const project = await reachedIn(deps.projectReach)(req, res, 'ask');
    if (!project) return;
    const now = new Date().toISOString();
    const title = trimmedText(fieldsOf(req.body).title) ?? 'New chat';
    const id = uuidv4();
    await deps.db.engine.saveConversation({ id, ownerId: project.ownerId, title, projectId: project.id, messages: [], createdAt: now, updatedAt: now });
    return res.status(201).json({ id, title });
  }));

  return router;
}
