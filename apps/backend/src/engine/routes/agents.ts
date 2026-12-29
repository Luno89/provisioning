import { Router, type Request, type Response } from 'express';
import { LANGUAGE_IDS } from '@koala/agent-engine';
import { asyncRoute, fieldsOf, principalFrom } from '../../platform/index.js';
import type { AgentService } from '../services/AgentService.js';
import { refusedSave, savedFrom, versionsRouter } from './definition-saves.js';

export interface AgentsRouterDeps {
  agents: AgentService;
}

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

export function agentsRouter(deps: AgentsRouterDeps): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = userOf(req).id;
    const [agents, deleted] = await Promise.all([deps.agents.list(ownerId), deps.agents.deleted(ownerId)]);
    res.json({ agents, deleted });
  }));

  router.get('/tools', asyncRoute(async (req: Request, res: Response) => {
    res.json({ tools: await deps.agents.grantable(userOf(req).id), languages: LANGUAGE_IDS });
  }));

  router.get('/:slug', asyncRoute(async (req: Request, res: Response) => {
    const agent = await deps.agents.get(userOf(req).id, String(req.params.slug));
    if (!agent) return res.status(404).json({ error: 'There is no agent with that slug' });
    return res.json({ agent });
  }));

  router.put('/:slug', asyncRoute(async (req: Request, res: Response) => {
    const slug = String(req.params.slug);
    if (fieldsOf(req.body).slug !== slug) return res.status(400).json({ error: `the agent in the body is not called "${slug}"` });

    const ownerId = userOf(req).id;
    const outcome = await deps.agents.save(ownerId, req.body, savedFrom(req, ownerId), principalFrom(req));
    if (!outcome.saved) return refusedSave(res, outcome, 'The agent does not hold together');
    return res.json({ agent: outcome.agent });
  }));

  router.use(versionsRouter({
    kept: deps.agents,
    restore: (req, { ownerId, id, version, how }) => deps.agents.restore(ownerId, id, version, how, principalFrom(req)),
    answered: ({ agent }) => ({ agent }),
    noSuchVersion: 'There is no such version of that agent',
    doesNotHold: 'That version does not hold together today',
  }));

  router.delete('/:slug', asyncRoute(async (req: Request, res: Response) => {
    const removed = await deps.agents.remove(userOf(req).id, String(req.params.slug));
    if (!removed) return res.status(404).json({ error: 'You have no copy of that agent to delete' });
    return res.json({ ok: true });
  }));

  return router;
}
