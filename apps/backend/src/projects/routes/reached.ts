import type { Request, Response } from 'express';
import { principalFrom } from '../../platform/index.js';
import type { ProjectAction, ProjectReach, ReachedProject } from '../lib/project-reach.js';

export type ReachedIn = (req: Request, res: Response, action: ProjectAction) => Promise<ReachedProject | undefined>;

export const reachedIn = (reach: ProjectReach, notFound?: string): ReachedIn => async (req, res, action) => {
  const reached = await reach(String(req.params.id ?? ''), principalFrom(req), action);
  if (reached.ok) return reached.project;
  res.status(reached.status).json({ error: reached.status === 404 && notFound ? notFound : reached.error });
  return undefined;
};
