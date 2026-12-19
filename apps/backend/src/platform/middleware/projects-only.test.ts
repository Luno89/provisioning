import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { routesInProcess } from '../testing/routes.js';
import { projectsOnly } from './projects-only.js';
import type { HarnessUser } from '../routes/test-harness.js';
import { principalOf, sessionPermissions } from '../lib/permissions.js';

const OWNER = { id: 'ann', email: 'ann@example.com' };
const OTHER = { id: 'bo', email: 'bo@example.com' };

const koala = async (user: HarnessUser) => routesInProcess({
  prefix: '/api',
  user,
  claims: { role: 'instance', instanceOwnerId: 'ann' },
  router: () => {
    const router = Router();
    router.use(projectsOnly([{ path: '/auth', under: true }, { method: 'GET', path: '/projects/:id/runs' }], 'ann'));
    router.get('/auth/me', (_req, res) => { res.json({ me: true }); });
    router.post('/auth/logout', (_req, res) => { res.json({ out: true }); });
    router.get('/projects/:id/runs', (_req, res) => { res.json([]); });
    router.post('/projects/:id/runs', (_req, res) => { res.status(201).json({ made: true }); });
    router.get('/projects/:id/runs/:run', (_req, res) => { res.json({}); });
    router.post('/conversations', (_req, res) => { res.status(201).json({ made: true }); });
    return router;
  },
});

const REFUSED = [403, { error: 'Only the owner of this Koala uses it beyond the projects they share.' }];

describe('a Koala for anyone signed in who is not its owner', () => {
  it('lets them reach only what is theirs to reach, and says so for the rest', async () => {
    const other = await koala(OTHER);
    expect((await other.get('/api/auth/me')).status).toBe(200);
    expect((await other.post('/api/auth/logout', {})).status).toBe(200);
    const refused = await other.post('/api/conversations', {});
    expect([refused.status, refused.data]).toEqual(REFUSED);
  });

  it('lets them read a project\'s address only in the way it is listed, never write to it or reach beneath it', async () => {
    const other = await koala(OTHER);
    expect((await other.get('/api/projects/p1/runs')).status).toBe(200);
    const written = await other.post('/api/projects/p1/runs', {});
    expect([written.status, written.data]).toEqual(REFUSED);
    const beneath = await other.get('/api/projects/p1/runs/r1');
    expect([beneath.status, beneath.data]).toEqual(REFUSED);
  });

  it('leaves its owner every address', async () => {
    const owner = await koala(OWNER);
    expect((await owner.post('/api/conversations', {})).status).toBe(201);
    expect((await owner.post('/api/projects/p1/runs', {})).status).toBe(201);
  });

  it('leaves every address to a space of its owner, where a check runs as them, and to no space of anyone else', async () => {
    const space = await koala({ id: 'check-space', email: 'check-space@koala.invalid', space: { person: 'ann', checkRunId: 'run-1', scenarioId: 'hello' } });
    expect((await space.post('/api/conversations', {})).status).toBe(201);
    const othersSpace = await koala({ id: 'bo-space', email: 'bo-space@koala.invalid', space: { person: 'bo', checkRunId: 'run-2', scenarioId: 'hello' } });
    const refused = await othersSpace.post('/api/conversations', {});
    expect([refused.status, refused.data]).toEqual(REFUSED);
  });

  it('tells the browser the same as it answers, for its owner, a space of theirs, a space of someone else\'s and anyone else', async () => {
    const people: HarnessUser[] = [
      OWNER,
      { id: 'check-space', email: 'check-space@koala.invalid', space: { person: 'ann', checkRunId: 'run-1', scenarioId: 'hello' } },
      { id: 'bo-space', email: 'bo-space@koala.invalid', space: { person: 'bo', checkRunId: 'run-2', scenarioId: 'hello' } },
      OTHER,
    ];
    for (const person of people) {
      const answered = (await (await koala(person)).post('/api/conversations', {})).status === 201;
      const told = sessionPermissions(principalOf(person, { role: 'instance', instanceOwnerId: 'ann' }), { holdsAccounts: false, instanceOwnerId: 'ann' }).use;
      expect(told, person.id).toBe(answered);
    }
  });
});
