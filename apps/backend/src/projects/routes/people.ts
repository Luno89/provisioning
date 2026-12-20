import { Router, type Request, type Response } from 'express';
import { asyncRoute, authorize, fieldsOf, principalFrom, projectResource, rolesOn, type Database, type ProjectMetadata } from '../../platform/index.js';
import { heldRoleProblem, removedRoles, rolesFrom, type RoleHolder } from '../lib/project-roles.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';

export interface ProjectPeopleRouterDeps {
  db: Pick<Database, 'projects'>;
  people: Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove'> | undefined;
}

const NO_ROOT = 'Only a Koala signed in through root has people on its projects';

const answered = <T,>(res: Response, outcome: AtRoot<T>, status = 200) =>
  (outcome.ok ? res.status(status).json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

export function projectPeopleRouter(deps: ProjectPeopleRouterDeps): Router {
  const router = Router();

  const ownersProject = async (req: Request, res: Response): Promise<{ id: string; name: string; people: NonNullable<ProjectPeopleRouterDeps['people']> } | undefined> => {
    const { people } = deps;
    if (!people) {
      res.status(404).json({ error: NO_ROOT });
      return undefined;
    }
    const project = (await deps.db.projects.getProjects()).find((held) => held.id === String(req.params.id ?? '') && !held.removal);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return undefined;
    }
    const resource = projectResource(project);
    const principal = principalFrom(req);
    const seen = authorize(principal, 'see', resource);
    const decision = seen.allowed ? authorize(principal, 'invite', resource) : seen;
    if (!decision.allowed) {
      res.status(decision.status).json({ error: decision.error });
      return undefined;
    }
    return { id: project.id, name: project.name, people };
  };

  const changedProject = async (req: Request, res: Response): Promise<ProjectMetadata | undefined> => {
    const project = (await deps.db.projects.getProjects()).find((held) => held.id === String(req.params.id ?? '') && !held.removal);
    const decision = project ? authorize(principalFrom(req), 'change', projectResource(project)) : { allowed: false as const, status: 404, error: 'Project not found' };
    if (!decision.allowed) {
      res.status(decision.status).json({ error: decision.error });
      return undefined;
    }
    return project;
  };

  router.get('/:id/roles', asyncRoute(async (req, res) => {
    const project = await changedProject(req, res);
    if (!project) return undefined;
    return res.json({ roles: rolesOn(project) });
  }));

  router.put('/:id/roles', asyncRoute(async (req, res) => {
    const project = await changedProject(req, res);
    if (!project) return undefined;
    const { roles: sent } = fieldsOf(req.body);
    const asked = rolesFrom(sent);
    if ('problem' in asked) return res.status(400).json({ error: asked.problem });
    const before = rolesOn(project);
    if (removedRoles(before, asked.value).length && deps.people) {
      const listed = await deps.people.list<{ members: RoleHolder[] }>(project.id);
      if (!listed.ok) return res.status(listed.status).json({ error: listed.error });
      const held = heldRoleProblem(before, asked.value, listed.value.members);
      if (held) return res.status(409).json({ error: held });
    }
    await deps.db.projects.saveProjectInfo({ id: project.id, roles: asked.value });
    return res.json({ roles: asked.value });
  }));

  router.get('/:id/people', asyncRoute(async (req, res) => {
    const project = await ownersProject(req, res);
    if (!project) return undefined;
    return answered(res, await project.people.list(project.id));
  }));

  router.post('/:id/people', asyncRoute(async (req, res) => {
    const project = await ownersProject(req, res);
    if (!project) return undefined;
    return answered(res, await project.people.invite(project.id, project.name, ((req.body ?? {}) as { email?: unknown }).email), 201);
  }));

  router.delete('/:id/invites/:inviteId', asyncRoute(async (req, res) => {
    const project = await ownersProject(req, res);
    if (!project) return undefined;
    return answered(res, await project.people.withdraw(project.id, String(req.params.inviteId ?? '')));
  }));

  router.delete('/:id/people/:personId', asyncRoute(async (req, res) => {
    const project = await ownersProject(req, res);
    if (!project) return undefined;
    return answered(res, await project.people.remove(project.id, String(req.params.personId ?? '')));
  }));

  return router;
}
