import type { Request } from 'express';

export const routeId = (req: Request): string => String(req.params.id ?? '');

export const signedInUser = (req: Request): { id: string; email: string } =>
  (req as unknown as { user: { id: string; email: string } }).user;
