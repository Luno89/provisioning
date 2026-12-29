import { Router, type Request, type Response } from 'express';
import { asyncRoute, authorize, fieldsOf, narrows, principalFrom, projectResource, rolesOn, shareFrom, sharedActions, type Database, type ProjectMetadata, type ProjectResource } from '../../platform/index.js';
import { heldRoleProblem, invitedRoleProblem, membersView, movedBy, rolesFrom, rolesMoveAnyone, SHARE_SAID, type Holder, type RoleHolder } from '../lib/project-roles.js';
import { projectReachIn } from '../lib/project-reach.js';
import type { AtRoot, ProjectPeopleAtRoot } from '../services/ProjectPeopleAtRoot.js';
import type { ProjectPresence } from '../services/ProjectPresence.js';

export interface HeldOnProject {
  narrowed(projectId: string, people: string[]): Promise<void>;
  changed(people: string[]): void;
}

export interface ProjectPeopleRouterDeps {
  db: Pick<Database, 'projects' | 'accounts'>;
  people: Pick<ProjectPeopleAtRoot, 'list' | 'invite' | 'withdraw' | 'remove' | 'setShare'> | undefined;
  held: HeldOnProject | undefined;
  presence: Pick<ProjectPresence, 'here'>;
}

const ROLE_BY_ID = 'Send the role by its id.';

const NO_ROOT ='Only a Koala signed in through root has people on its projects';

const answered = <T,>(res: Response, outcome: AtRoot<T>, status = 200) =>
  (outcome.ok ? res.status(status).json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

export function projectPeopleRouter(deps: ProjectPeopleRouterDeps): Router {
  if (deps.people && !deps.held) throw new Error('a Koala with people on its projects is told how to reach whoever a role change moves');
  const router = Router();

  const ownersProject = async (req: Request, res: Response): Promise<{ id: string; name: string; resource: ProjectResource; people: NonNullable<ProjectPeopleRouterDeps['people']> } | undefined> => {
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
    return { id: project.id, name: project.name, resource, people };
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
    const reach = deps.people && deps.held && rolesMoveAnyone(before, asked.value) ? { people: deps.people, held: deps.held } : undefined;
    const listed = reach ? await reach.people.list<{ members: Holder[]; invites: RoleHolder[] }>(project.id) : undefined;
    if (listed && !listed.ok) return res.status(listed.status).json({ error: listed.error });
    const members = listed?.value.members ?? [];
    const held = heldRoleProblem(before, asked.value, members) ?? invitedRoleProblem(before, asked.value, listed?.value.invites ?? []);
    if (held) return res.status(409).json({ error: held });
    await deps.db.projects.saveProjectInfo({ id: project.id, roles: asked.value });
    if (reach) {
      const { narrowed, changed } = movedBy(project.id, before, asked.value, members);
      if (narrowed.length) await reach.held.narrowed(project.id, narrowed);
      if (changed.length) reach.held.changed(changed);
    }
    return res.json({ roles: asked.value });
  }));

  router.put('/:id/people/:personId', asyncRoute(async (req, res) => {
    const project = await ownersProject(req, res);
    if (!project) return undefined;
    const body = fieldsOf(req.body);
    if (body.as !== undefined && typeof body.as !== 'string') return res.status(400).json({ error: ROLE_BY_ID });
    const share = shareFrom(body);
    if (!share) return res.status(400).json({ error: SHARE_SAID });
    if (share.as && !rolesOn(project.resource).some((role) => role.id === share.as)) return res.status(400).json({ error: `${project.name} has no role called ${share.as}.` });
    const listed = await project.people.list<{ members: Holder[] }>(project.id);
    if (!listed.ok) return answered(res, listed);
    const personId = String(req.params.personId ?? '');
    const holder = listed.value.members.find((member) => member.personId === personId);
    if (!holder) return res.status(404).json({ error: 'That person is not on this project' });
    const narrowed = narrows(sharedActions(project.resource, holder), sharedActions(project.resource, share));
    return answered(res, await project.people.setShare(project.id, personId, { ...share, narrowed }));
  }));

  router.get('/:id/members', asyncRoute(async (req, res) => {
    const reached = await projectReachIn(deps.db.projects)(String(req.params.id ?? ''), principalFrom(req), 'see');
    if (!reached.ok || reached.project.removal) return res.status(reached.ok ? 404 : reached.status).json({ error: reached.ok ? 'Project not found' : reached.error });
    const { project } = reached;
    const account = await deps.db.accounts.getUserById(project.ownerId);
    if (!account) return res.status(409).json({ error: `The owner of ${project.name} has no account on this Koala, so who is on it cannot be told.` });
    const owner = { personId: project.ownerId, email: account.email };
    const listed = deps.people ? await deps.people.list<{ members: (Holder & { joinedAt: string })[] }>(project.id) : undefined;
    if (listed && !listed.ok) return answered(res, listed);
    const visits = await deps.db.projects.getVisits(project.id);
    return res.json(membersView(owner, rolesOn(project), listed?.value.members ?? [], { here: deps.presence.here(project.id), visits }));
  }));

  router.get('/:id/people', asyncRoute(async (req, res) => {
    const project = await ownersProject(req, res);
    if (!project) return undefined;
    return answered(res, await project.people.list(project.id));
  }));

  router.post('/:id/people', asyncRoute(async (req, res) => {
    const project = await ownersProject(req, res);
    if (!project) return undefined;
    const { email, as } = fieldsOf(req.body);
    if (as !== undefined && typeof as !== 'string') return res.status(400).json({ error: ROLE_BY_ID });
    if (as !== undefined && !rolesOn(project.resource).some((role) => role.id === as)) return res.status(400).json({ error: `${project.name} has no role called ${as}.` });
    return answered(res, await project.people.invite(project.id, project.name, email, as), 201);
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
