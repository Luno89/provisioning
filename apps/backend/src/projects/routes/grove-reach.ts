import type { Request } from 'express';
import { principalFrom, type ProjectAction } from '../../platform/index.js';
import { groveReach, type GroveReached, type GroveRef } from '../lib/grove-view.js';
import type { ProjectsStore } from '../store.js';

export type GroveStore = Pick<ProjectsStore, 'getProjects' | 'getTrees' | 'getBranches' | 'getLeaves'>;

export const idOf = (req: Request): string => String(req.params.id ?? '');

export const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

export async function reachIn(db: GroveStore, req: Request, ref: GroveRef, action: ProjectAction, missing: string): Promise<GroveReached> {
  const [projects, trees, branches, leaves] = await Promise.all([db.getProjects(), db.getTrees(), db.getBranches(), db.getLeaves()]);
  return groveReach(principalFrom(req), { projects, trees, branches, leaves }, ref, action, missing);
}
