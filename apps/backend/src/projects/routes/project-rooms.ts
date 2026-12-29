import { Router, type Request, type Response } from 'express';
import { asyncRoute, principalFrom, type Database } from '../../platform/index.js';
import { reachedIn } from './reached.js';
import { roomsOf } from '../lib/project-rooms.js';
import type { ProjectChannelService } from '../services/ProjectChannelService.js';
import type { ProjectReach } from '../lib/project-reach.js';

export interface ProjectRoomsRouterDeps {
  channels: Pick<ProjectChannelService, 'ensure'>;
  db: { engine: Pick<Database['engine'], 'getConversations'>; projects: Pick<Database['projects'], 'getTrees'> };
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

  return router;
}
