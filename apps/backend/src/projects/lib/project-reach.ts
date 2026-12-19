import { authorize } from '../../platform/lib/permissions.js';
import type { Actions, Database, Principal, ProjectMetadata } from '../../platform/index.js';

export type ProjectAction = Actions['project'];

export type ReachedProject = ProjectMetadata & { ownerId: string };

export type Reach = { ok: true; project: ReachedProject } | { ok: false; status: number; error: string };

export type ProjectReach = (id: string, principal: Principal, action: ProjectAction) => Promise<Reach>;

const NOT_FOUND: Reach = { ok: false, status: 404, error: 'Project not found' };

const owned = (project: ProjectMetadata | undefined): project is ReachedProject => Boolean(project?.ownerId);

export function reachOf(project: ProjectMetadata | undefined, principal: Principal, action: ProjectAction): Reach {
  if (!owned(project)) return NOT_FOUND;
  const resource = { kind: 'project' as const, id: project.id, ownerId: project.ownerId };
  if (!authorize(principal, 'see', resource).allowed) return NOT_FOUND;
  const decision = authorize(principal, action, resource);
  return decision.allowed ? { ok: true, project } : { ok: false, status: decision.status, error: decision.error };
}

export const projectReachIn = (store: Pick<Database['projects'], 'getProjects'>): ProjectReach =>
  async (id, principal, action) => reachOf((await store.getProjects()).find((project) => project.id === id), principal, action);
