import { Router, type Request, type Response } from 'express';
import { asyncRoute, authorize, fieldsOf, principalFrom, type Database } from '../../platform/index.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';

export interface KoalaPeopleRouterDeps {
  db: Pick<Database, 'projects'>;
  people: Pick<ProjectPeopleAtRoot, 'everyone' | 'signIns' | 'removeEverywhere' | 'shareApp' | 'setAppRole' | 'removeFromApp' | 'withdrawAppInvite'> | undefined;
}

interface Everyone {
  people: { projects: { projectId: string; name: string }[] }[];
  invites: ({ projectId: string; projectName: string } | { app: string })[];
  apps: unknown[];
}

const NO_ROOT = 'Only a Koala signed in through root has people on it';

const answered = <T,>(res: Response, outcome: AtRoot<T>) =>
  (outcome.ok ? res.json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

export function koalaPeopleRouter(deps: KoalaPeopleRouterDeps): Router {
  const router = Router();

  const owners = (req: Request, res: Response, action: 'manage-people' | 'see-sign-ins' = 'manage-people'): NonNullable<KoalaPeopleRouterDeps['people']> | undefined => {
    const decision = authorize(principalFrom(req), action, { kind: 'instance-settings' });
    if (!decision.allowed) {
      res.status(decision.status).json({ error: decision.error });
      return undefined;
    }
    if (!deps.people) {
      res.status(404).json({ error: NO_ROOT });
      return undefined;
    }
    return deps.people;
  };

  router.get('/', asyncRoute(async (req, res) => {
    const people = owners(req, res);
    if (!people) return undefined;
    const listed = await people.everyone<Everyone>();
    if (!listed.ok) return answered(res, listed);
    const names = new Map((await deps.db.projects.getProjects()).filter((project) => !project.removal).map((project) => [project.id, project.name]));
    return res.json({
      ...listed.value,
      people: listed.value.people.map((person) => ({ ...person, projects: person.projects.map((project) => ({ ...project, name: names.get(project.projectId) ?? project.name })) })),
      invites: listed.value.invites.map((invite) => ('projectId' in invite ? { ...invite, projectName: names.get(invite.projectId) ?? invite.projectName } : invite)),
    });
  }));

  router.get('/sign-ins', asyncRoute(async (req, res) => {
    const people = owners(req, res, 'see-sign-ins');
    if (!people) return undefined;
    const { before } = req.query;
    res.setHeader('Cache-Control', 'no-store');
    return answered(res, await people.signIns(typeof before === 'string' ? before : undefined));
  }));

  router.delete('/:personId', asyncRoute(async (req, res) => {
    const people = owners(req, res);
    if (!people) return undefined;
    return answered(res, await people.removeEverywhere(String(req.params.personId ?? '')));
  }));

  router.post('/apps/:app', asyncRoute(async (req, res) => {
    const people = owners(req, res);
    if (!people) return undefined;
    const { email, as } = fieldsOf(req.body);
    const shared = await people.shareApp(String(req.params.app ?? ''), email, as);
    return shared.ok ? res.status(201).json(shared.value) : answered(res, shared);
  }));

  router.put('/apps/:app/:personId', asyncRoute(async (req, res) => {
    const people = owners(req, res);
    if (!people) return undefined;
    return answered(res, await people.setAppRole(String(req.params.app ?? ''), String(req.params.personId ?? ''), fieldsOf(req.body).as));
  }));

  router.delete('/apps/:app/invites/:inviteId', asyncRoute(async (req, res) => {
    const people = owners(req, res);
    if (!people) return undefined;
    return answered(res, await people.withdrawAppInvite(String(req.params.app ?? ''), String(req.params.inviteId ?? '')));
  }));

  router.delete('/apps/:app/:personId', asyncRoute(async (req, res) => {
    const people = owners(req, res);
    if (!people) return undefined;
    return answered(res, await people.removeFromApp(String(req.params.app ?? ''), String(req.params.personId ?? '')));
  }));

  return router;
}
