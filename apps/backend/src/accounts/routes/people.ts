import { Router, type Request } from 'express';
import { asyncRoute, type OpenRoute, type UserMetadata } from '../../platform/index.js';
import type { People } from '../services/People.js';

export type KoalaStanding = ({ open: true } | { open: false; offlineSince?: string | undefined }) & { koalaAddress?: string | undefined };

export interface PeopleRouterDeps {
  people: Pick<People, 'invitation' | 'join' | 'sharedWith' | 'leave'>;
  standingOf(instanceId: string): Promise<KoalaStanding>;
}

export const PEOPLE_OPEN: readonly OpenRoute[] = ['/invitation/:code'];

export function peopleRouter(deps: PeopleRouterDeps): Router {
  const router = Router();
  const userOf = (req: Request): UserMetadata => (req as unknown as { user: UserMetadata }).user;

  router.get('/invitation/:code', asyncRoute(async (req, res) => {
    const invitation = await deps.people.invitation(String(req.params.code ?? ''));
    if (!invitation) return res.status(404).json({ error: 'There is no such invite' });
    return res.json(invitation);
  }));

  router.post('/join', asyncRoute(async (req, res) => {
    const code = ((req.body ?? {}) as { code?: unknown }).code;
    if (typeof code !== 'string' || !code) return res.status(400).json({ error: 'send the invite\'s code as "code"' });
    const user = userOf(req);
    const joined = await deps.people.join(code, { id: user.id, email: user.email });
    return joined.ok ? res.json(joined.value) : res.status(joined.status).json({ error: joined.error });
  }));

  router.get('/projects', asyncRoute(async (req, res) => {
    const shared = await deps.people.sharedWith(userOf(req).id);
    const standings = new Map(await Promise.all([...new Set([...shared.projects, ...shared.apps].map((thing) => thing.instanceId))]
      .map(async (instanceId) => [instanceId, await deps.standingOf(instanceId)] as const)));
    return res.json({
      projects: shared.projects.map((project) => ({ ...project, ...standings.get(project.instanceId) })),
      apps: shared.apps.map((app) => ({ ...app, ...standings.get(app.instanceId) })),
    });
  }));

  router.delete('/projects/:instanceId/:projectId', asyncRoute(async (req, res) => {
    const left = await deps.people.leave(userOf(req).id, String(req.params.instanceId ?? ''), { kind: 'project', id: String(req.params.projectId ?? '') });
    return left.ok ? res.json(left.value) : res.status(left.status).json({ error: left.error });
  }));

  router.delete('/apps/:instanceId/:app', asyncRoute(async (req, res) => {
    const left = await deps.people.leave(userOf(req).id, String(req.params.instanceId ?? ''), { kind: 'app', id: String(req.params.app ?? '') });
    return left.ok ? res.json(left.value) : res.status(left.status).json({ error: left.error });
  }));

  return router;
}
