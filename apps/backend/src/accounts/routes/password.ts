import { Router, type Request, type Response } from 'express';
import { asyncRoute, type UserMetadata, type OpenRoute } from '../../platform/index.js';
import type { Answered, PasswordService } from '../services/PasswordService.js';
import type { Devices } from './device.js';
import { signedFrom } from './signed-from.js';

export interface PasswordRouterDeps {
  passwords: Pick<PasswordService, 'forgot' | 'resend' | 'reset' | 'change'>;
  devices: Pick<Devices, 'known' | 'kept'>;
}

const bodyOf = (req: Request): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;

const answer = <T extends object>(res: Response, outcome: Answered<T>, shape: (value: T) => unknown) =>
  (outcome.ok ? res.json(shape(outcome)) : res.status(outcome.status).json({ error: outcome.error }));

export const PASSWORD_OPEN: readonly OpenRoute[] = ['/forgot', '/forgot/resend', '/reset'];

export function passwordRouter(deps: PasswordRouterDeps): Router {
  const router = Router();

  router.post('/forgot', asyncRoute(async (req, res) => {
    answer(res, await deps.passwords.forgot(bodyOf(req).email, signedFrom(req)), ({ reset, devCode }) => ({ reset, ...(devCode ? { devCode } : {}) }));
  }));

  router.post('/forgot/resend', asyncRoute(async (req, res) => {
    answer(res, await deps.passwords.resend(bodyOf(req).id, signedFrom(req)), ({ reset, devCode }) => ({ reset, ...(devCode ? { devCode } : {}) }));
  }));

  router.post('/reset', asyncRoute(async (req, res) => {
    const { id, code, password } = bodyOf(req);
    answer(res, await deps.passwords.reset({ id, code, password }, signedFrom(req)), ({ email }) => ({ reset: true, email }));
  }));

  router.post('/', asyncRoute(async (req: Request, res: Response) => {
    const user = (req as { user?: UserMetadata }).user;
    if (!user) return res.status(401).json({ error: 'Sign in first' });
    const { password, current, code } = bodyOf(req);
    const changed = await deps.passwords.change(user, { password, current, code }, await deps.devices.known(req), await deps.devices.kept(req), signedFrom(req));
    return answer(res, changed, () => ({ changed: true }));
  }));

  return router;
}
