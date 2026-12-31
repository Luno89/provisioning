import { describe, expect, it, vi } from 'vitest';
import { matches, mock } from 'vitest-mock-extended';
import type { Principal } from '../../platform/lib/permissions.js';
import { removalProgressOf, removalProgressToken, signJWT } from '../../platform/lib/auth.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { OPERATOR, PERSON, routesInProcess } from '../../platform/testing/routes.js';
import { SecurityEvents, type CliSignIns } from '../services/SecurityEvents.js';
import type { AccountRemovalService } from '../services/AccountRemovalService.js';
import { accountRouter } from './account.js';

type Removal = Pick<AccountRemovalService, 'preview' | 'remove' | 'removalProgress'>;

const KEY = 'progress-key';

const set = async (user: typeof PERSON | null = PERSON) => {
  const removal = mock<Removal>();
  const clearSession = vi.fn();
  const confirmed = vi.fn(async () => undefined);
  const security = new SecurityEvents({ db: memoryDatabase() });
  const live = new Map<string, Set<string>>();
  const ended: Array<[string, string]> = [];
  const cliSignIns: CliSignIns = {
    cliSignInsOf: async (personId) => live.get(personId) ?? new Set(),
    endCliSignIn: async (personId, signIn) => { ended.push([personId, signIn]); },
  };
  const routes = await routesInProcess({ prefix: '/api/account', router: () => accountRouter({ removal, clearSession, confirmed, progressKey: KEY, security, cliSignIns }), user, open: user === null });
  return { removal, clearSession, confirmed, security, routes, live, ended };
};

const onClock = async (use: (at: (time: string) => void) => Promise<void>): Promise<void> => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-11T10:00:00Z'));
    await use((time) => vi.setSystemTime(new Date(time)));
  } finally {
    vi.useRealTimers();
  }
};

describe('what happened to the person\'s account', () => {
  it('shows a person their own events alone, further back on asking, kept from any cache', async () => {
    const { routes, security } = await set();
    await security.record({ ownerId: PERSON.id, kind: 'password-changed', address: '203.0.113.4' });
    await security.record({ ownerId: OPERATOR.id, kind: 'two-factor-off' });
    const answer = await routes.get<{ events: Array<{ said: string }> }>('/api/account/security');
    expect([answer.status, answer.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(answer.data).toEqual({ events: [expect.objectContaining({ kind: 'password-changed', address: '203.0.113.4', said: 'Your Koala password was changed.' })] });
    expect((await routes.get('/api/account/security', { user: OPERATOR })).data).toEqual({ events: [expect.objectContaining({ kind: 'two-factor-off' })] });
    expect((await routes.get(`/api/account/security?before=${encodeURIComponent('2000-01-01T00:00:00.000Z~x')}`)).data).toEqual({ events: [] });
    expect((await routes.get('/api/account/security?before=nonsense')).status).toBe(400);
    expect((await routes.get(`/api/account/security?ownerId=${OPERATOR.id}`)).data).toEqual({ events: [expect.objectContaining({ kind: 'password-changed' })] });
  });

  it('is asked for signed in', async () => {
    const { routes } = await set();
    expect((await routes.get('/api/account/security', { user: null })).status).toBe(401);
    expect((await routes.post('/api/account/security/e1/end-sign-in', {}, { user: null })).status).toBe(401);
  });

  it('ends the sign-in of the CLI a person names in their own list, and nothing that is not one or is someone else\'s', async () => {
    const { routes, security, live, ended } = await set();
    live.set(PERSON.id, new Set(['grant-1']));
    await security.record({ ownerId: PERSON.id, kind: 'signed-in', cli: { signIn: 'grant-1' } });
    await security.record({ ownerId: OPERATOR.id, kind: 'signed-in', cli: { signIn: 'grant-2' } });
    await security.record({ ownerId: PERSON.id, kind: 'password-changed' });
    const listed = async (user: typeof PERSON) => (await routes.get<{ events: Array<{ id: string; kind: string; cli?: string }> }>('/api/account/security', { user })).data.events;
    const mine = await listed(PERSON);
    const cli = mine.find((event) => event.kind === 'signed-in')!;
    expect(cli.cli).toBe('signed-in');
    const end = (id: string) => routes.post(`/api/account/security/${id}/end-sign-in`, {});
    for (const id of [mine.find((event) => event.kind === 'password-changed')!.id, (await listed(OPERATOR))[0]!.id, 'nothing']) {
      const refused = await end(id);
      expect([refused.status, refused.data]).toEqual([404, { error: 'That is not a sign-in of the CLI on your account' }]);
    }
    expect(ended).toEqual([]);
    expect((await end(cli.id)).data).toEqual({ ended: true });
    expect(ended).toEqual([[PERSON.id, 'grant-1']]);
  });
});

describe('the person\'s own page while their account is removed', () => {
  const removal = { startedAt: 'then', requestedBy: PERSON.id, state: { state: 'running' as const, done: [] } };

  it('hands the person, as their removal starts, what reads its progress for their account alone', async () => {
    const { removal: service, routes } = await set();
    service.remove.mockResolvedValue({ ok: true, state: { state: 'running', done: [] } });
    const answer = await routes.delete<{ progress: string }>('/api/account', { body: { confirm: PERSON.email } });
    expect(removalProgressOf(answer.data.progress, KEY)).toBe(PERSON.id);
  });

  it('shows the removal\'s progress to whoever holds it, signed in or not, and then that it is removed', async () => {
    const { removal: service, routes } = await set(null);
    service.removalProgress.calledWith('bob').mockResolvedValue({ removal });
    const progress = { authorization: `Bearer ${removalProgressToken('bob', KEY)}` };
    expect(await routes.get('/api/account/removal/progress', { headers: progress })).toMatchObject({ status: 200, data: { removal } });
    service.removalProgress.calledWith('bob').mockResolvedValue({ removed: true });
    expect(await routes.get('/api/account/removal/progress', { headers: progress })).toMatchObject({ status: 200, data: { removed: true } });
  });

  it('renews what reads the progress each time it shows a removal still running, and gives none once the account is removed', async () => {
    const { removal: service, routes } = await set(null);
    service.removalProgress.calledWith('bob').mockResolvedValue({ removal });
    await onClock(async (at) => {
      let held = removalProgressToken('bob', KEY);
      for (const later of ['2026-12-11T10:50:00Z', '2026-12-11T11:40:00Z', '2026-12-11T12:30:00Z']) {
        at(later);
        const answer = await routes.get<{ removal: unknown; progress: string }>('/api/account/removal/progress', { headers: { authorization: `Bearer ${held}` } });
        expect(answer).toMatchObject({ status: 200, data: { removal } });
        expect(removalProgressOf(answer.data.progress, KEY)).toBe('bob');
        held = answer.data.progress;
      }
      service.removalProgress.calledWith('bob').mockResolvedValue({ removed: true });
      const done = await routes.get('/api/account/removal/progress', { headers: { authorization: `Bearer ${held}` } });
      expect(done).toMatchObject({ status: 200, data: { removed: true } });
      expect(done.data).not.toHaveProperty('progress');
    });
  });

  it('shows nothing to what reads the progress once it has gone unrenewed for as long as a removal page is followed', async () => {
    const { removal: service, routes } = await set(null);
    service.removalProgress.calledWith('bob').mockResolvedValue({ removal });
    await onClock(async (at) => {
      const held = removalProgressToken('bob', KEY);
      at('2026-12-11T11:00:01Z');
      expect(await routes.get('/api/account/removal/progress', { headers: { authorization: `Bearer ${held}` } })).toMatchObject({ status: 401, data: { error: 'This does not show a removal' } });
      expect(service.removalProgress).not.toHaveBeenCalled();
    });
  });

  it('shows nothing without it, with one signed for something else or with another key, or once the account is not being removed', async () => {
    const { removal: service, routes } = await set();
    for (const headers of [{}, { authorization: 'Bearer nonsense' }, { authorization: `Bearer ${signJWT('oauth-state', { progressOf: PERSON.id }, KEY, 60)}` }, { authorization: `Bearer ${removalProgressToken(PERSON.id, 'other-key')}` }]) {
      expect(await routes.get('/api/account/removal/progress', { headers }), JSON.stringify(headers)).toMatchObject({ status: 401, data: { error: 'This does not show a removal' } });
    }
    expect(service.removalProgress).not.toHaveBeenCalled();
    expect(await routes.get('/api/account/removal/progress', { headers: { authorization: `Bearer ${removalProgressToken(PERSON.id, KEY)}` } })).toMatchObject({ status: 404, data: { error: 'This account is not being removed' } });
  });
});

describe('/api/account', () => {
  it('shows what removing the signed-in person\'s own account would take with it', async () => {
    const { removal, routes } = await set();
    removal.preview.calledWith(PERSON.id).mockResolvedValue({ email: PERSON.email, blockers: [] });
    expect((await routes.get('/api/account/removal')).data).toEqual({ email: PERSON.email, blockers: [] });
  });

  it('says there is no such account when there is none to preview', async () => {
    const { routes } = await set();
    const answer = await routes.get('/api/account/removal');
    expect(answer.status).toBe(404);
    expect(answer.data).toEqual({ error: 'There is no such account' });
  });

  it('starts the removal as the person asking, with what they typed, and signs them out', async () => {
    const { removal, clearSession, confirmed, routes } = await set();
    removal.remove.calledWith(
      matches<{ ownerId: string; requestedBy: string; confirm: string }>((request) => request.ownerId === PERSON.id && request.requestedBy === PERSON.id && request.confirm === PERSON.email),
      matches<Principal>((principal) => principal.id === PERSON.id),
      matches<() => Promise<unknown>>((proof) => typeof proof === 'function'),
    ).mockResolvedValue({ ok: true, state: { state: 'running', done: [] } });
    const answer = await routes.delete('/api/account', { body: { confirm: PERSON.email } });
    expect(answer.status).toBe(202);
    expect(answer.data).toEqual({ state: { state: 'running', done: [] }, progress: expect.any(String) as string });
    expect(removalProgressOf((answer.data as { progress: string }).progress, KEY)).toBe(PERSON.id);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(confirmed).not.toHaveBeenCalled();
  });

  it('asks the proof the route was given, only when the service asks for it', async () => {
    const { removal, confirmed, routes } = await set();
    confirmed.mockResolvedValue(undefined);
    removal.remove.mockImplementation(async (_request, _principal, proven) => {
      await proven?.();
      return { ok: true, state: { state: 'none' } };
    });
    await routes.delete('/api/account', { body: { confirm: PERSON.email } });
    expect(confirmed).toHaveBeenCalledTimes(1);
  });

  it('keeps the session and answers with the refusal, whatever status it carries', async () => {
    const { removal, clearSession, routes } = await set();
    removal.remove.mockResolvedValue({ ok: false, refusal: { status: 409, error: 'The account cannot be removed yet', blockers: ['the app "odoo" is still deployed; remove it first'] } });
    const answer = await routes.delete('/api/account', { body: { confirm: PERSON.email } });
    expect(answer.status).toBe(409);
    expect(answer.data).toEqual({ status: 409, error: 'The account cannot be removed yet', blockers: ['the app "odoo" is still deployed; remove it first'] });
    expect(clearSession).not.toHaveBeenCalled();
  });

  it('takes a missing or non-text confirmation as an empty one', async () => {
    const { removal, routes } = await set();
    removal.remove.mockResolvedValue({ ok: false, refusal: { status: 400, error: 'Type the account\'s email to confirm' } });
    await routes.delete('/api/account', { body: { confirm: 7 } });
    await routes.delete('/api/account');
    expect(removal.remove.mock.calls.map(([request]) => request.confirm)).toEqual(['', '']);
  });
});
