import type { Request } from 'express';
import { principalFrom, type ProjectAction } from '../../platform/index.js';
import { groveReach, type GroveReached, type GroveRef } from '../lib/grove-view.js';
import type { ProjectsStore } from '../store.js';

export type GroveStore = Pick<ProjectsStore, 'getProjects' | 'getTrees' | 'getBranches' | 'getLeaves'>;

export async function reachIn(db: GroveStore, req: Request, ref: GroveRef, action: ProjectAction, missing: string): Promise<GroveReached> {
  const [projects, trees, branches, leaves] = await Promise.all([db.getProjects(), db.getTrees(), db.getBranches(), db.getLeaves()]);
  return groveReach(principalFrom(req), { projects, trees, branches, leaves }, ref, action, missing);
}
