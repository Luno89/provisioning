import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';
import { randomUUID } from 'node:crypto';
import { DependencyDownError } from '../lib/dependencies.js';
import { failedHere } from '@koala/engine-core/telemetry';
import { WorkStopped } from '@koala/engine-core/work-for';

export function asyncRoute<P = ParamsDictionary>(
  handler: (req: Request<P>, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler<P> {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

export const UNEXPECTED_FAILURE = 'Something went wrong on our side; give this error id if you report it';

const deliberate = (status: number | undefined): status is number => status !== undefined && status < 500;

export function errorResponder(
  err: Error & { status?: number },
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  failedHere(err);
  if (res.headersSent) return next(err);
  if (err instanceof DependencyDownError) {
    res.status(503).json({ error: err.message, dependency: err.dependency, since: err.since, reason: err.reason });
    return;
  }
  if (err instanceof WorkStopped) {
    res.status(409).json({ error: err.message });
    return;
  }
  if (deliberate(err.status)) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const errorId = randomUUID();
  console.error(`[error ${errorId}] ${req.method} ${req.originalUrl}: ${err.stack ?? err.message}`);
  const signedIn = Boolean((req as { user?: unknown }).user);
  res.status(err.status ?? 500).json({ error: signedIn ? err.message : UNEXPECTED_FAILURE, errorId });
}
