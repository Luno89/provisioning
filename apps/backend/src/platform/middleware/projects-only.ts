import type { RequestHandler } from 'express';
import { authorize, type Principal } from '../lib/permissions.js';

export function projectsOnly(reachable: readonly string[]): RequestHandler {
  return (req, res, next) => {
    const principal = (req as { principal?: Principal }).principal;
    if (!principal || reachable.some((path) => req.path === path || req.path.startsWith(`${path}/`))) return next();
    const decision = authorize(principal, 'use', { kind: 'install' });
    if (!decision.allowed) return res.status(decision.status).json({ error: decision.error });
    return next();
  };
}
