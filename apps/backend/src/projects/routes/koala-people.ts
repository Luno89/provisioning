import { Router, type Request, type Response } from 'express';
import { asyncRoute, authorize, principalFrom, type Database } from '../../platform/index.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';

export interface KoalaPeopleRouterDeps {
  db: Pick<Database, 'projects'>;
  people: Pick<ProjectPeopleAtRoot, 'everyone' | 'removeEverywhere'> | undefined;
}

interface Everyone {
  people: { projects: { projectId: string; name: string }[] }[];
  invites: { projectId: string; projectName: string }[];
}

const NO_ROOT = 'Only a Koala signed in through root has people on it';

const answered = <T,>(res: Response, outcome: AtRoot<T>) =>
  (outcome.ok ? res.json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

export function koalaPeopleRouter(deps: KoalaPeopleRouterDeps): Router {
  const router = Router();

  const owners = (req: Request, res: Response): NonNullable<KoalaPeopleRouterDeps['people']> | undefined => {
    const decision = authorize(principalFrom(req), 'manage-people', { kind: 'instance-settings' });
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
      people: listed.value.people.map((person) => ({ ...person, projects: person.projects.map((project) => ({ ...project, name: names.get(project.projectId) ?? project.name })) })),
      invites: listed.value.invites.map((invite) => ({ ...invite, projectName: names.get(invite.projectId) ?? invite.projectName })),
    });
  }));

  router.delete('/:personId', asyncRoute(async (req, res) => {
    const people = owners(req, res);
    if (!people) return undefined;
    return answered(res, await people.removeEverywhere(String(req.params.personId ?? '')));
  }));

  return router;
}
