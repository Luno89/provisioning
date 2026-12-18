import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { routesInProcess } from '../testing/routes.js';
import { projectsOnly } from './projects-only.js';

const OWNER = { id: 'ann', email: 'ann@example.com' };
const OTHER = { id: 'bo', email: 'bo@example.com' };

const koala = async (user: typeof OWNER) => routesInProcess({
  prefix: '/api',
  user,
  claims: { role: 'instance', instanceOwnerId: 'ann' },
  router: () => {
    const router = Router();
    router.use(projectsOnly(['/auth/me', '/auth/sessions']));
    router.get('/auth/me', (_req, res) => { res.json({ me: true }); });
    router.post('/conversations', (_req, res) => { res.status(201).json({ made: true }); });
    return router;
  },
});

describe('a Koala for anyone signed in who is not its owner', () => {
  it('lets them reach only what is theirs to reach, and says so for the rest', async () => {
    const other = await koala(OTHER);
    expect((await other.get('/api/auth/me')).status).toBe(200);
    const refused = await other.post('/api/conversations', {});
    expect([refused.status, refused.data]).toEqual([403, { error: 'Only the owner of this Koala uses it beyond the projects they share.' }]);
  });

  it('leaves its owner every address', async () => {
    const owner = await koala(OWNER);
    expect((await owner.post('/api/conversations', {})).status).toBe(201);
  });
});
