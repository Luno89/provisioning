import { Router, type Request } from 'express';
import { asyncRoute, type OpenRoute, type UserMetadata } from '../../platform/index.js';
import type { ProjectPeople } from '../services/ProjectPeople.js';

export type KoalaStanding = { open: true } | { open: false; offlineSince?: string | undefined };

export interface PeopleRouterDeps {
  people: Pick<ProjectPeople, 'invitation' | 'join' | 'projectsOn'>;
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
    const members = await deps.people.projectsOn(userOf(req).id);
    const projects = await Promise.all(members.map(async (member) => ({
      instanceId: member.instanceId,
      projectId: member.projectId,
      name: member.projectName,
      ownerEmail: member.ownerEmail,
      ...(await deps.standingOf(member.instanceId)),
    })));
    return res.json({ projects });
  }));

  return router;
}
