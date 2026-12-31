import type { RequestHandler } from 'express';
import { authorize, type Principal } from '../lib/permissions.js';

export interface Reachable {
  path: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  under?: boolean;
}

const segmentsOf = (path: string): string[] => path.split('/').filter(Boolean);

export function reaches(entry: Reachable, method: string, path: string): boolean {
  if (entry.method && entry.method !== method) return false;
  const pattern = segmentsOf(entry.path);
  const asked = segmentsOf(path);
  if (entry.under ? asked.length < pattern.length : asked.length !== pattern.length) return false;
  return pattern.every((segment, at) => segment.startsWith(':') || segment === asked[at]);
}

export function projectsOnly(reachable: readonly Reachable[], ownerId: string): RequestHandler {
  return (req, res, next) => {
    const principal = (req as { principal?: Principal }).principal;
    if (!principal || reachable.some((entry) => reaches(entry, req.method, req.path))) return next();
    const decision = authorize(principal, 'use', { kind: 'install', ownerId });
    if (!decision.allowed) return res.status(decision.status).json({ error: decision.error });
    return next();
  };
}
