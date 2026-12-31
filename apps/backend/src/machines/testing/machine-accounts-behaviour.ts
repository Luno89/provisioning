import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Database } from '../../platform/lib/db-interface.js';
import { SecurityEvents } from '../../accounts/index.js';
import { MACHINE_CODE_TTL_SECONDS } from '../lib/machines.js';
import { anyOf, containing } from '../../platform/lib/test-matchers.js';
import { MachineAccounts, type AccountMachine, type MachineAccountsDeps, type MachineFollowers } from '../services/MachineAccounts.js';
import { machineClientsAt, machineSignInKey, machineTokenAt } from '../../instances/testing/registration-code.js';

export function machineAccountsBehaviour(make: () => Promise<Database>): void {
  const DAY = 24 * 60 * 60 * 1000;
  const ROOT_URL = 'https://app.koala.example';

  let db: Database;
  let followers: ReturnType<typeof mock<MachineFollowers>>;
  let told: Array<[string, string, unknown]>;
  let browsersTold: string[];
  let mesh: ReturnType<typeof mock<Required<NonNullable<MachineAccountsDeps['mesh']>>>>;
  let clock: Date;
  let registrations: Array<{ id: string; ownerId: string }>;
  let addressed: AccountMachine[];

  const accounts = (over: Partial<MachineAccountsDeps> = {}, meshLoginServer: string | undefined = 'https://mesh.koala.example') => new MachineAccounts({
    store: db.machines,
    settings: { url: ROOT_URL, meshLoginServer, registry: '100.64.0.1:5001' },
    koala: {
      of: async (ownerId) => (ownerId === 'bo' ? { url: 'https://bo.people.example', audience: 'inst-bo' } : undefined),
      machineAddress: async (machine) => { addressed.push(machine); },
    },
    followers,
    toMachines: { removed: (deviceId) => { told.push([deviceId, 'machine:removed', undefined]); return true; }, koala: (deviceId, koala) => { told.push([deviceId, 'machine:koala', koala]); return true; } },
    toOwner: { machinesChanged: (ownerId) => { browsersTold.push(ownerId); } },
    mesh,
    security: new SecurityEvents({ db }),
    clients: { ...machineClientsAt(db), machineRegistrationCode: async (machine) => { registrations.push(machine); return `registration-${registrations.length}`; } },
    now: () => clock,
    ...over,
  });

  const keyProof = async (deviceId: string): Promise<string> => {
    await db.machines.updateLocalAgentDevice(deviceId, { set: { signIn: machineSignInKey() } });
    return machineTokenAt(db, deviceId);
  };

  const stored = async (id: string) => (await db.machines.getLocalAgentDevices()).find((candidate) => candidate.id === id);

  const joined = async (machines: MachineAccounts, ownerId = 'bo', body: Parameters<MachineAccounts['join']>[1] = { hostname: 'laptop', rootDir: '/home/me/koala', os: 'Linux x86_64' }) => {
    const { code } = await machines.createJoinCode(ownerId);
    const outcome = await machines.join(code, body);
    if (!outcome.ok) throw new Error(outcome.error);
    return outcome.value;
  };

  beforeEach(async () => {
    db = await make();
    clock = new Date(Math.floor(Date.now() / 1000) * 1000);
    registrations = [];
    addressed = [];
    followers = mock<MachineFollowers>();
    followers.joined.mockResolvedValue(undefined);
    followers.removed.mockResolvedValue(undefined);
    followers.changed.mockResolvedValue(undefined);
    told = [];
    browsersTold = [];
    mesh = mock<Required<NonNullable<MachineAccountsDeps['mesh']>>>();
    mesh.createPreAuthKey.mockResolvedValue({ key: 'preauth-key' });
    mesh.meshAddresses.mockResolvedValue(['100.64.0.7', '100.64.0.9', '100.64.0.10']);
  });

  describe('adding a machine to the account, at root', () => {
    it('gives a one-line command from root whose code expires with the hour', async () => {
      const made = await accounts().createJoinCode('bo');
      expect(made.command).toBe(`curl -fsSL ${ROOT_URL}/machine.sh | sh -s -- ${made.code}`);
      expect(Date.parse(made.expiresAt) - clock.getTime()).toBe(MACHINE_CODE_TTL_SECONDS * 1000);
    });

    it('counts the hour from the time it is now when it is given no clock', async () => {
      const before = Date.now();
      const made = await accounts({ now: undefined }).createJoinCode('bo');
      expect(Date.parse(made.expiresAt)).toBeGreaterThanOrEqual(before + MACHINE_CODE_TTL_SECONDS * 1000);
      expect(Date.parse(made.expiresAt)).toBeLessThanOrEqual(Date.now() + MACHINE_CODE_TTL_SECONDS * 1000);
    });

    it('joins the machine once, handing it a one-use code to register its own key rather than a token of root\'s, and tells its Koala', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      const outcome = await machines.join(code, { hostname: 'laptop', rootDir: '/home/me/koala', os: 'Linux x86_64' });
      if (!outcome.ok) throw new Error(outcome.error);
      const { deviceId, env } = outcome.value;
      expect(env).toMatchObject({ KOALA_ROOT_URL: ROOT_URL, KOALA_DEVICE_ID: deviceId, KOALA_ROOT_DIR: '/home/me/koala', MESH_LOGIN_SERVER: 'https://mesh.koala.example', MESH_AUTH_KEY: 'preauth-key', KOALA_REGISTRY: '100.64.0.1:5001', KOALA_REGISTRATION_TOKEN: 'registration-1' });
      expect(registrations).toEqual([{ id: deviceId, ownerId: 'bo' }]);
      const saved = (await stored(deviceId))!;
      expect(saved).toMatchObject({ ownerId: 'bo', name: 'laptop', rootDir: '/home/me/koala', os: 'Linux x86_64', createdAt: clock.toISOString() });
      expect(Object.keys(env).sort()).toEqual(['KOALA_DEVICE_ID', 'KOALA_REGISTRATION_TOKEN', 'KOALA_REGISTRY', 'KOALA_ROOT_DIR', 'KOALA_ROOT_URL', 'MESH_AUTH_KEY', 'MESH_LOGIN_SERVER']);
      expect(Object.keys(saved).sort()).toEqual(['createdAt', 'id', 'joinedAt', 'name', 'os', 'ownerId', 'rootDir']);
      expect(saved.joinedAt).toBe(clock.toISOString());
      expect(followers.joined).toHaveBeenCalledWith({ id: deviceId, ownerId: 'bo', name: 'laptop', rootDir: '/home/me/koala', os: 'Linux x86_64', createdAt: clock.toISOString() });
      expect(await machines.join(code, { hostname: 'other', rootDir: '/x' })).toEqual({ ok: false, status: 401, error: 'that command has expired or was already used: make a new one on Machines' });
    });

    it('refuses a code it never gave, one that has run out, and a request without a code or a full path', async () => {
      const machines = accounts();
      expect(await machines.join(undefined, { rootDir: '/x' })).toEqual({ ok: false, status: 400, error: 'send the code from Machines as "code"' });
      expect(await machines.join('made-up', { rootDir: '/x' })).toMatchObject({ ok: false, status: 401 });
      const { code } = await machines.createJoinCode('bo');
      expect(await machines.join(code, { rootDir: 'koala' })).toEqual({ ok: false, status: 400, error: 'send the folder Koala may work in as "rootDir", a full path' });
      clock = new Date(clock.getTime() + (MACHINE_CODE_TTL_SECONDS + 1) * 1000);
      expect(await machines.join(code, { rootDir: '/x' })).toMatchObject({ ok: false, status: 401 });
    });

    it('names a machine "machine" when it sends no name, and shortens what it sends', async () => {
      const machines = accounts();
      const nameless = await joined(machines, 'bo', { rootDir: '/home/me/koala' });
      expect((await stored(nameless.deviceId))?.name).toBe('machine');
      const long = await joined(machines, 'bo', { hostname: ` ${'h'.repeat(200)} `, rootDir: '/', os: '  ' });
      expect((await stored(long.deviceId))?.name).toHaveLength(80);
      expect((await stored(long.deviceId))?.os).toBeUndefined();
    });

    it('tells the person of a machine that joined and of one they removed, with where each was done from, and nothing of one that only joined again', async () => {
      const machines = accounts();
      const from = { address: '203.0.113.4' };
      const events = async () => (await db.accounts.securityEventsOf('bo', { limit: 10 })).map(({ id: _id, at: _at, ...event }) => event);
      const { code } = await machines.createJoinCode('bo');
      const first = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala', os: 'Linux x86_64' }, from);
      if (!first.ok) throw new Error(first.error);
      const joinedEvent = { ownerId: 'bo', kind: 'machine-joined', machine: 'desk', address: '203.0.113.4', device: 'Linux x86_64' };
      expect(await events()).toEqual([joinedEvent]);
      await joined(machines, 'bo', { hostname: 'desk', rootDir: '/home/me/koala', replaces: await keyProof(first.value.deviceId) });
      expect(await events()).toEqual([joinedEvent]);
      expect(await machines.remove('eve', first.value.deviceId, from)).toBe(false);
      expect(await db.accounts.securityEventsOf('eve', { limit: 10 })).toEqual([]);
      expect(await events()).toEqual([joinedEvent]);
      clock = new Date(clock.getTime() + 1000);
      expect(await machines.remove('bo', first.value.deviceId, { address: '198.51.100.7', device: 'Firefox on Linux' })).toBe(true);
      expect((await events())).toEqual(expect.arrayContaining([joinedEvent, { ownerId: 'bo', kind: 'machine-removed', machine: 'desk', address: '198.51.100.7', device: 'Firefox on Linux' }]));
      expect(await events()).toHaveLength(2);
    });

    it('adds and removes no machine it could not write down: a refused join leaves none on the account, and a refused removal leaves it on it, told nothing, to be removed again', async () => {
      const machines = accounts();
      const refuseOnce = () => vi.spyOn(db.accounts, 'addSecurityEvent').mockRejectedValueOnce(new Error('the store refused the write'));
      const kinds = async () => (await db.accounts.securityEventsOf('bo', { limit: 10 })).map((event) => event.kind).sort();
      let refused = refuseOnce();
      await expect(joined(machines)).rejects.toThrow('the store refused the write');
      expect(await db.machines.getLocalAgentDevices()).toEqual([]);
      await expect(joined(machines)).resolves.toBeDefined();
      refused.mockRestore();
      const [machine] = await machines.list('bo');
      refused = refuseOnce();
      await expect(machines.remove('bo', machine!.id)).rejects.toThrow('the store refused the write');
      expect(await stored(machine!.id)).toBeDefined();
      expect(told).toEqual([]);
      expect(followers.removed).not.toHaveBeenCalled();
      expect(await kinds()).toEqual(['machine-joined']);
      expect(await machines.remove('bo', machine!.id)).toBe(true);
      refused.mockRestore();
      expect(await stored(machine!.id)).toBeUndefined();
      expect(await kinds()).toEqual(['machine-joined', 'machine-removed']);
    });

    it('tells the person of a machine their Koala brought to their account, once', async () => {
      const machine = { id: 'old', name: 'attic', rootDir: '/home/me', createdAt: '2026-01-01T00:00:00.000Z' };
      await accounts().adoptFrom('bo', [machine]);
      await accounts().adoptFrom('bo', [machine]);
      expect((await db.accounts.securityEventsOf('bo', { limit: 10 })).map((event) => [event.kind, event.machine])).toEqual([['machine-joined', 'attic']]);
    });

    it('still joins when its Koala cannot be told, saying so', async () => {
      followers.joined.mockRejectedValue(new Error('instance is down'));
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const outcome = await joined(accounts());
      expect(await stored(outcome.deviceId)).toBeDefined();
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('instance is down'));
      warned.mockRestore();
    });

    it('replaces the machine it ran on before when the command runs there again, keeping it and telling no Koala of a new one', async () => {
      const machines = accounts();
      const first = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/home/me/koala' });
      const before = (await stored(first.deviceId))!;
      followers.joined.mockClear();
      const { code } = await machines.createJoinCode('bo');
      const again = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/work', replaces: await keyProof(first.deviceId) });
      expect(again.ok && again.value.deviceId).toBe(first.deviceId);
      const replaced = (await stored(first.deviceId))!;
      expect(replaced).toMatchObject({ rootDir: '/home/me/work', createdAt: before.createdAt });
      expect(replaced.signIn).toBeUndefined();
      expect(await db.machines.getLocalAgentDevices()).toHaveLength(1);
      expect(followers.joined).not.toHaveBeenCalled();
    });

    it('adds a second machine rather than replace one that is not the person\'s own', async () => {
      const machines = accounts();
      const first = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/x' });
      const stranger = await joined(machines, 'cy', { hostname: 'desk', rootDir: '/x', replaces: await keyProof(first.deviceId) });
      expect(stranger.deviceId).not.toBe(first.deviceId);
      expect(await db.machines.getLocalAgentDevices()).toHaveLength(2);
    });

    it('replaces the person\'s machine that never registered a key when a later join names it, keeping its one entry and telling no Koala of a new one', async () => {
      const machines = accounts();
      const first = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/home/me/koala' });
      followers.joined.mockClear();
      const again = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/home/me/work', neverRegistered: first.deviceId });
      expect(again.deviceId).toBe(first.deviceId);
      expect(await db.machines.getLocalAgentDevices()).toHaveLength(1);
      expect((await stored(first.deviceId))?.rootDir).toBe('/home/me/work');
      expect(followers.joined).not.toHaveBeenCalled();
    });

    it('adds a machine rather than replace one named by its id that holds a key, or that is another person\'s', async () => {
      const machines = accounts();
      const keyed = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/x' });
      await db.machines.updateLocalAgentDevice(keyed.deviceId, { set: { signIn: machineSignInKey() } });
      const unkeyed = await joined(machines, 'bo', { hostname: 'laptop', rootDir: '/x' });
      const byId = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/x', neverRegistered: keyed.deviceId });
      const stranger = await joined(machines, 'cy', { hostname: 'laptop', rootDir: '/x', neverRegistered: unkeyed.deviceId });
      expect([byId.deviceId, stranger.deviceId]).not.toContain(keyed.deviceId);
      expect(stranger.deviceId).not.toBe(unkeyed.deviceId);
      expect(await db.machines.getLocalAgentDevices()).toHaveLength(4);
    });

    it('shows the person why a machine could not replace its key and when that key stops working, until it replaces it', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      const since = '2026-09-01T00:00:00.000Z';
      await db.machines.updateLocalAgentDevice(deviceId, { set: { signIn: { ...machineSignInKey(), since } } });
      await machines.keyReplaced(deviceId, { replaced: false, problem: 'the disk was full' });
      expect((await machines.listOnline('bo'))[0]?.keyReplacement).toEqual({ reason: 'the disk was full', failedAt: clock.toISOString(), stopsAt: '2026-11-30T00:00:00.000Z' });
      expect(browsersTold).toContain('bo');
      await machines.keyReplaced(deviceId, { replaced: true });
      expect((await machines.listOnline('bo'))[0]?.keyReplacement).toBeUndefined();
    });

    it('replaces the machine whose key the command proves, even once that key has lived its 90 days', async () => {
      const machines = accounts();
      const first = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/home/me/koala' });
      await db.machines.updateLocalAgentDevice(first.deviceId, { set: { signIn: { ...machineSignInKey(), since: new Date(Date.now() - 91 * DAY).toISOString() } } });
      const { code } = await machines.createJoinCode('bo');
      const again = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/work', replaces: await machineTokenAt(db, first.deviceId) });
      expect(again.ok && again.value.deviceId).toBe(first.deviceId);
      expect(await db.machines.getLocalAgentDevices()).toHaveLength(1);
    });

    it('hands a machine a key to the private network when root has one, and refuses when it cannot make one', async () => {
      const { env } = await joined(accounts({}, 'https://mesh.koala.example'));
      expect(env).toMatchObject({ MESH_LOGIN_SERVER: 'https://mesh.koala.example', MESH_AUTH_KEY: 'preauth-key' });
      expect(mesh.createPreAuthKey).toHaveBeenCalledWith('bo', { reusable: false, expirySeconds: MACHINE_CODE_TTL_SECONDS });
      const blind = accounts({ mesh: undefined }, 'https://mesh.koala.example');
      const { code } = await blind.createJoinCode('bo');
      expect(await blind.join(code, { rootDir: '/x' })).toEqual({ ok: false, status: 503, error: 'this Koala has a mesh address but cannot reach Headscale to let the machine join it' });
    });

    it('adds no machine where root runs no private network, saying why, since a machine takes work only over it', async () => {
      const meshless = accounts({}, '');
      const said = 'Koala\'s root runs no private network (MESH_LOGIN_SERVER is not set), and a machine takes work only over it, so none can be added';
      await expect(meshless.createJoinCode('bo')).rejects.toMatchObject({ status: 409, message: said });
      const { code } = await accounts().createJoinCode('bo');
      expect(await meshless.join(code, { rootDir: '/x' })).toEqual({ ok: false, status: 409, error: said });
      expect(await db.machines.getLocalAgentDevices()).toEqual([]);
    });

    it('lists a person\'s machines as their Koala needs them, without any token', async () => {
      const machines = accounts();
      const mine = await joined(machines, 'bo');
      await joined(machines, 'cy');
      const listed = await machines.list('bo');
      expect(listed).toEqual([{ id: mine.deviceId, ownerId: 'bo', name: 'laptop', rootDir: '/home/me/koala', os: 'Linux x86_64', createdAt: clock.toISOString() }]);
    });
  });

  describe('a join\'s progress, as the machine reports it with its code', () => {
    const started = { stage: 'k3s', title: 'Installing k3s', state: 'started' };
    const failed = { stage: 'k3s', title: 'Installing k3s', state: 'failed', why: 'the k3s downloaded is not the one Koala pins' };
    const minutes = (count: number) => { clock = new Date(clock.getTime() + count * 60_000); };

    it('records each stage on the join, from when the code is made until after the machine joined, and tells the owner\'s browsers', async () => {
      const machines = accounts();
      const { code, expiresAt } = await machines.createJoinCode('bo');
      expect(await machines.joins('bo')).toEqual([]);
      expect(await machines.reportJoinProgress(code, { stage: 'node', title: 'Node.js of Koala\'s own', state: 'already-done' })).toEqual({ ok: true, value: { recorded: true } });
      expect(browsersTold).toEqual(['bo']);
      const [first] = await machines.joins('bo');
      expect(first).toEqual({ id: anyOf(String), stage: 'node', title: 'Node.js of Koala\'s own', state: 'already-done', at: clock.toISOString(), expiresAt, joined: false });
      const outcome = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala' });
      if (!outcome.ok) throw new Error(outcome.error);
      minutes(5);
      expect(await machines.reportJoinProgress(code, started)).toEqual({ ok: true, value: { recorded: true } });
      expect(await machines.joins('bo')).toEqual([{ id: first!.id, ...started, at: clock.toISOString(), expiresAt, joined: true }]);
      expect(await machines.joins('cy')).toEqual([]);
      expect(JSON.stringify(await machines.joins('bo'))).not.toContain(code);
    });

    it('refuses a report without the code, with one it never gave or that ran out, and one that does not follow the contract, recording nothing', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      expect(await machines.reportJoinProgress(undefined, started)).toMatchObject({ ok: false, status: 401 });
      expect(await machines.reportJoinProgress('made-up', started)).toMatchObject({ ok: false, status: 401 });
      expect(await machines.reportJoinProgress(code, { ...started, state: 'skipped' })).toMatchObject({ ok: false, status: 400, error: containing('"state"') });
      expect(await machines.reportJoinProgress(code, { stage: 'k3s', title: 'Installing k3s', state: 'failed' })).toMatchObject({ ok: false, status: 400 });
      minutes(61);
      expect(await machines.reportJoinProgress(code, started)).toEqual({ ok: false, status: 401, error: 'that command has expired, or its join has finished or was dismissed: make a new one on Machines' });
      expect(await machines.joins('bo')).toEqual([]);
      expect(browsersTold).toEqual([]);
    });

    it('keeps a failed join with its stage and why after its code runs out, until the same command runs again and replaces it', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      await machines.reportJoinProgress(code, failed);
      minutes(1);
      expect(await machines.reportJoinProgress(code, started)).toMatchObject({ ok: true });
      expect((await machines.joins('bo')).map((join) => [join.state, join.why])).toEqual([['started', undefined]]);
      await machines.reportJoinProgress(code, failed);
      minutes(120);
      expect(await machines.joins('bo')).toEqual([expect.objectContaining(failed)]);
      expect((await db.machines.getMachineJoin(createHash('sha256').update(code).digest('hex')))?.keptUntil).toBeUndefined();
    });

    it('lets a code nobody ran go with its hour, and keeps one that reported or joined until it ends', async () => {
      const machines = accounts();
      const quiet = await machines.createJoinCode('bo');
      const reporting = await machines.createJoinCode('bo');
      const used = await machines.createJoinCode('bo');
      const hashOf = (code: string) => createHash('sha256').update(code).digest('hex');
      expect((await db.machines.getMachineJoin(hashOf(quiet.code)))?.keptUntil).toBe(quiet.expiresAt);
      await machines.reportJoinProgress(reporting.code, started);
      expect((await db.machines.getMachineJoin(hashOf(reporting.code)))?.keptUntil).toBeUndefined();
      expect(await machines.join(used.code, { hostname: 'desk', rootDir: '/home/me/koala' })).toMatchObject({ ok: true });
      expect((await db.machines.getMachineJoin(hashOf(used.code)))?.keptUntil).toBeUndefined();
    });

    it('keeps hearing a join after its code\'s hour once the machine joined with it, since a join has no deadline', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      expect(await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala' })).toMatchObject({ ok: true });
      minutes(180);
      expect(await machines.reportJoinProgress(code, { stage: 'k3s', title: 'Installing k3s', state: 'done' })).toEqual({ ok: true, value: { recorded: true } });
      expect(await machines.joins('bo')).toEqual([expect.objectContaining({ stage: 'k3s', state: 'done', at: clock.toISOString(), joined: true })]);
    });

    it('ends a join once the machine it made has connected and its last stage is done, hearing the stage still running when it connected', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      const hash = createHash('sha256').update(code).digest('hex');
      const outcome = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala' });
      if (!outcome.ok) throw new Error(outcome.error);
      await machines.reportJoinProgress(code, { stage: 'service', title: 'Starting it', state: 'started' });
      browsersTold = [];
      await machines.joinFinished(outcome.value.deviceId);
      expect(await machines.joins('bo')).toEqual([]);
      expect(browsersTold).toEqual(['bo']);
      expect(await db.machines.getMachineJoin(hash)).toBeDefined();
      expect(await machines.reportJoinProgress(code, { stage: 'service', title: 'Starting it', state: 'done' })).toMatchObject({ ok: true });
      expect(await db.machines.getMachineJoin(hash)).toBeUndefined();
      expect(await machines.reportJoinProgress(code, started)).toMatchObject({ ok: false, status: 401 });
      browsersTold = [];
      await machines.joinFinished(outcome.value.deviceId);
      await machines.joinFinished('gone');
      expect(browsersTold).toEqual([]);
    });

    it('ends a join at once when its machine connects after its last stage was done', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      const outcome = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala' });
      if (!outcome.ok) throw new Error(outcome.error);
      await machines.reportJoinProgress(code, { stage: 'service', title: 'Starting it', state: 'done' });
      await machines.joinFinished(outcome.value.deviceId);
      expect(await db.machines.getMachineJoin(createHash('sha256').update(code).digest('hex'))).toBeUndefined();
      expect(await machines.joins('bo')).toEqual([]);
    });

    it('keeps a join its machine connected during, through every stage before the last, as when the same command runs again on a machine whose agent is running', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      const hash = createHash('sha256').update(code).digest('hex');
      const outcome = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala' });
      if (!outcome.ok) throw new Error(outcome.error);
      await machines.reportJoinProgress(code, { stage: 'join', title: 'Joining', state: 'done' });
      await machines.joinFinished(outcome.value.deviceId);
      expect(await db.machines.getMachineJoin(hash)).toBeDefined();
      for (const stage of ['mesh', 'k3s-settings', 'k3s', 'helm']) {
        expect(await machines.reportJoinProgress(code, { stage, title: stage, state: 'already-done' })).toMatchObject({ ok: true });
      }
      expect(await db.machines.getMachineJoin(hash)).toBeDefined();
      expect(await machines.reportJoinProgress(code, { stage: 'service', title: 'Starting it', state: 'done' })).toMatchObject({ ok: true });
      expect(await db.machines.getMachineJoin(hash)).toBeUndefined();
    });

    it('shows a stage that fails after the machine connected, until dismissed', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      const outcome = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala' });
      if (!outcome.ok) throw new Error(outcome.error);
      await machines.reportJoinProgress(code, { stage: 'service', title: 'Starting it', state: 'started' });
      await machines.joinFinished(outcome.value.deviceId);
      await machines.reportJoinProgress(code, { stage: 'service', title: 'Starting it', state: 'failed', why: 'systemctl --user enable failed' });
      const [shown] = await machines.joins('bo');
      expect(shown).toMatchObject({ stage: 'service', state: 'failed', why: 'systemctl --user enable failed' });
      expect(await machines.dismissJoin('bo', shown!.id)).toMatchObject({ ok: true });
    });

    it('is finished when the machine it joined in its own place connects, and not before', async () => {
      const machines = accounts();
      const before = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/home/me/koala' });
      const { code } = await machines.createJoinCode('bo');
      const again = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala', replaces: await keyProof(before.deviceId) });
      if (!again.ok) throw new Error(again.error);
      expect(again.value.deviceId).toBe(before.deviceId);
      await machines.reportJoinProgress(code, started);
      expect(await machines.joins('bo')).toEqual([expect.objectContaining(started)]);
      await machines.joinFinished(again.value.deviceId);
      expect(await machines.joins('bo')).toEqual([]);
    });

    it('replaces a machine\'s failed join when a new command runs on that machine, and removes it with the machine', async () => {
      const machines = accounts();
      const first = await machines.createJoinCode('bo');
      const joined1 = await machines.join(first.code, { hostname: 'desk', rootDir: '/home/me/koala' });
      if (!joined1.ok) throw new Error(joined1.error);
      await machines.reportJoinProgress(first.code, failed);
      const second = await machines.createJoinCode('bo');
      await machines.reportJoinProgress(second.code, started);
      expect(await machines.joins('bo')).toHaveLength(2);
      browsersTold = [];
      const joined2 = await machines.join(second.code, { hostname: 'desk', rootDir: '/home/me/koala', replaces: await keyProof(joined1.value.deviceId) });
      if (!joined2.ok) throw new Error(joined2.error);
      expect((await machines.joins('bo')).map((join) => join.state)).toEqual(['started']);
      expect(browsersTold).toEqual(['bo']);
      await machines.reportJoinProgress(second.code, failed);
      browsersTold = [];
      expect(await machines.remove('bo', joined2.value.deviceId)).toBe(true);
      expect(await machines.joins('bo')).toEqual([]);
      expect(browsersTold).toEqual(['bo']);
    });

    it('dismisses only the person\'s own join, once it failed, its unused command expired, or the machine joined with it', async () => {
      const machines = accounts();
      const { code } = await machines.createJoinCode('bo');
      await machines.reportJoinProgress(code, started);
      const [join] = await machines.joins('bo');
      expect(await machines.dismissJoin('bo', join!.id)).toEqual({ ok: false, status: 409, error: 'that command can still join a machine; it can be dismissed once it fails, its command expires or a machine joins with it' });
      await machines.reportJoinProgress(code, failed);
      expect(await machines.dismissJoin('cy', join!.id)).toEqual({ ok: false, status: 404, error: 'no such join on your account' });
      expect(await machines.dismissJoin('bo', 'nothing')).toEqual({ ok: false, status: 404, error: 'no such join on your account' });
      browsersTold = [];
      expect(await machines.dismissJoin('bo', join!.id)).toEqual({ ok: true, value: { dismissed: true } });
      expect(await machines.joins('bo')).toEqual([]);
      expect(browsersTold).toEqual(['bo']);
      expect(await machines.reportJoinProgress(code, started)).toMatchObject({ ok: false, status: 401 });
      const quiet = await machines.createJoinCode('bo');
      await machines.reportJoinProgress(quiet.code, started);
      minutes(61);
      const [expired] = await machines.joins('bo');
      expect(await machines.dismissJoin('bo', expired!.id)).toMatchObject({ ok: true });
      const used = await machines.createJoinCode('bo');
      expect(await machines.join(used.code, { hostname: 'desk', rootDir: '/home/me/koala' })).toMatchObject({ ok: true });
      await machines.reportJoinProgress(used.code, started);
      const [joining] = await machines.joins('bo');
      expect(await machines.dismissJoin('bo', joining!.id)).toMatchObject({ ok: true });
      expect(await machines.reportJoinProgress(used.code, started)).toMatchObject({ ok: false, status: 401 });
    });

    it('lists the person\'s machines with their joins', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines, 'bo');
      const { code } = await machines.createJoinCode('bo');
      await machines.reportJoinProgress(code, started);
      const mine = await machines.mine('bo');
      expect(mine.machines.map((machine) => machine.id)).toEqual([deviceId]);
      expect(mine.joins).toEqual([expect.objectContaining(started)]);
    });
  });

  describe('taking an instance\'s machines from before root held them', () => {
    it('keeps each with its id for the instance\'s owner, once, and nothing of the token the instance once gave it', async () => {
      const machines = accounts();
      const createdAt = new Date(clock.getTime() - 30 * DAY).toISOString();
      const before = { id: 'old-desk', ownerId: 'someone-else', name: 'desk', rootDir: '/home/bo/koala', createdAt, tokenHash: 'h'.repeat(64), issuedAt: createdAt, expiresAt: clock.toISOString(), agents: [{ id: 'x' }] };
      expect(await machines.adoptFrom('bo', [before, { id: 'no-folder', name: 'x', createdAt: 'then' }, 'nonsense'])).toEqual({ adopted: 1 });
      expect(await stored('old-desk')).toEqual({ id: 'old-desk', ownerId: 'bo', name: 'desk', rootDir: '/home/bo/koala', createdAt });
      expect(await machines.adoptFrom('bo', [{ ...before, name: 'changed' }])).toEqual({ adopted: 0 });
      expect((await stored('old-desk'))?.name).toBe('desk');
    });
  });

  describe('where a machine\'s Koala is', () => {
    it('names its Koala and the resource the machine asks root tokens for there, and no token of its own', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines, 'bo');
      expect(await machines.koalaFor(deviceId)).toEqual({ url: 'https://bo.people.example', resource: 'urn:koala:instance:inst-bo' });
    });

    it('names none for a person with no Koala yet, or a machine that is gone, and tells each of a person\'s machines', async () => {
      const machines = accounts();
      const theirs = await joined(machines, 'cy');
      expect(await machines.koalaFor(theirs.deviceId)).toBeUndefined();
      expect(await machines.koalaFor('gone')).toBeUndefined();
      const mine = await joined(machines, 'bo');
      await machines.tellKoala('bo');
      expect(told).toEqual([[mine.deviceId, 'machine:koala', expect.objectContaining({ url: 'https://bo.people.example' })]]);
    });
  });

  describe('removing a machine', () => {
    it('tells the machine, deletes it, takes it off the mesh and tells its Koala', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      await db.machines.updateLocalAgentDevice(deviceId, { set: { meshIp: '100.64.0.9' } });
      mesh.removeNode.mockResolvedValue(undefined);
      expect(await machines.remove('bo', deviceId)).toBe(true);
      expect(await stored(deviceId)).toBeUndefined();
      expect(told).toEqual([[deviceId, 'machine:removed', undefined]]);
      expect(mesh.removeNode).toHaveBeenCalledWith('bo', '100.64.0.9');
      expect(followers.removed).toHaveBeenCalledWith(expect.objectContaining({ id: deviceId, ownerId: 'bo' }));
    });

    it('removes no one else\'s machine', async () => {
      const machines = accounts();
      const theirs = await joined(machines, 'cy');
      expect(await machines.remove('bo', theirs.deviceId)).toBe(false);
      expect(await machines.remove('bo', 'nothing')).toBe(false);
      expect(await stored(theirs.deviceId)).toBeDefined();
      expect(followers.removed).not.toHaveBeenCalled();
    });

    it('is removed even when the mesh or its Koala cannot be cleaned up, saying so', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      await db.machines.updateLocalAgentDevice(deviceId, { set: { meshIp: '100.64.0.9' } });
      mesh.removeNode.mockRejectedValue(new Error('headscale is down'));
      followers.removed.mockRejectedValue(new Error('instance is down'));
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(await machines.remove('bo', deviceId)).toBe(true);
      expect(await stored(deviceId)).toBeUndefined();
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('headscale is down'));
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('instance is down'));
      warned.mockRestore();
    });
  });

  describe('a machine that took Koala off itself because its account is being removed', () => {
    const removing = async () => {
      const removals: [string, { id: string; problem?: string | undefined }][] = [];
      const installs = { start: vi.fn(), unregisteredOn: vi.fn(), machineRemoved: vi.fn(async () => undefined) };
      const over = { installs, removals: { uninstalled: async (ownerId: string, word: { id: string; problem?: string | undefined }) => { removals.push([ownerId, word]); } } };
      const machines = accounts(over as Partial<MachineAccountsDeps>);
      const { deviceId } = await joined(machines);
      return { machines, deviceId, removals, installs, leaving: () => db.machines.updateLocalAgentDevice(deviceId, { set: { meshIp: '100.64.0.9', removal: { startedAt: 'then' } } }) };
    };

    it('is told to the account\'s removal, with what it could not take off, and is gone from the account, the mesh and its Koala', async () => {
      const { machines, deviceId, removals, installs, leaving } = await removing();
      await leaving();
      mesh.removeNode.mockResolvedValue(undefined);
      await machines.uninstalled(deviceId, 'k3s is still there');
      expect(removals).toEqual([['bo', { id: deviceId, problem: 'k3s is still there' }]]);
      expect(installs.machineRemoved).toHaveBeenCalledWith(deviceId);
      expect(await stored(deviceId)).toBeUndefined();
      expect(mesh.removeNode).toHaveBeenCalledWith('bo', '100.64.0.9');
      expect(followers.removed).toHaveBeenCalledWith(expect.objectContaining({ id: deviceId, ownerId: 'bo' }));
      expect(browsersTold.at(-1)).toBe('bo');
    });

    it('stays on the account when its removal could not be told, so the machine says it again', async () => {
      const { deviceId, leaving } = await removing();
      await leaving();
      const machines = accounts({ removals: { uninstalled: async () => { throw new Error('Temporal is away'); } } });
      await expect(machines.uninstalled(deviceId)).rejects.toThrow('Temporal is away');
      expect(await stored(deviceId)).toBeDefined();
      await expect(accounts().uninstalled(deviceId)).rejects.toThrow('this server removes no accounts, so a machine has no removal to tell');
      expect(await stored(deviceId)).toBeDefined();
    });

    it('is heard only from a machine whose account is being removed', async () => {
      const { machines, deviceId, removals } = await removing();
      await machines.uninstalled(deviceId);
      await machines.uninstalled('gone');
      expect(removals).toEqual([]);
      expect(await stored(deviceId)).toBeDefined();
    });
  });

  describe('what a machine tells root', () => {
    it('tells the owner\'s pages each time what Machines shows of a machine changes: it joins, connects, goes off, is given its mesh address, or is removed', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      expect(browsersTold).toEqual(['bo']);
      await machines.seen(deviceId);
      expect(browsersTold).toEqual(['bo', 'bo']);
      await machines.recordMeshIp(deviceId, '100.64.0.9');
      expect(browsersTold).toEqual(['bo', 'bo', 'bo']);
      await machines.recordMeshIp(deviceId, '100.64.0.9');
      await machines.wentOff(deviceId);
      expect(browsersTold).toEqual(['bo', 'bo', 'bo', 'bo']);
      mesh.removeNode.mockResolvedValue(undefined);
      expect(await machines.remove('bo', deviceId)).toBe(true);
      expect(browsersTold).toEqual(['bo', 'bo', 'bo', 'bo', 'bo']);
    });

    it('notes when it was last seen, and its mesh address, only a real one, once, telling its Koala', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      await machines.seen(deviceId);
      expect((await stored(deviceId))?.lastSeenAt).toBe(clock.toISOString());
      await machines.recordMeshIp(deviceId, '100.64.0.9');
      await machines.recordMeshIp(deviceId, '10.0.0.1');
      await machines.recordMeshIp(deviceId, undefined);
      expect((await stored(deviceId))?.meshIp).toBe('100.64.0.9');
      expect(followers.changed).toHaveBeenCalledTimes(1);
      followers.changed.mockRejectedValue(new Error('instance is down'));
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await machines.recordMeshIp(deviceId, '100.64.0.10');
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('instance is down'));
      warned.mockRestore();
      const updates = vi.spyOn(db.machines, 'updateLocalAgentDevice');
      await machines.recordMeshIp(deviceId, '100.64.0.10');
      await machines.recordMeshIp('gone', '100.64.0.10');
      expect(updates).not.toHaveBeenCalled();
    });

    it('shows the owner why a mesh address the private network does not give their machines was not taken, and takes one it does', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      browsersTold = [];
      await machines.recordMeshIp(deviceId, '100.64.0.66');
      expect(mesh.meshAddresses).toHaveBeenCalledWith('bo');
      const [refused] = await machines.listOnline('bo');
      expect(refused).not.toHaveProperty('meshIp');
      expect(refused?.meshRefusal).toEqual({ reason: 'Koala\'s private network does not give 100.64.0.66 to one of your machines, so Koala does not take it as this machine\'s address', at: clock.toISOString() });
      expect(browsersTold).toEqual(['bo']);
      expect(followers.changed).toHaveBeenCalledTimes(1);
      await machines.recordMeshIp(deviceId, '100.64.0.7');
      const [taken] = await machines.listOnline('bo');
      expect(taken).toMatchObject({ meshIp: '100.64.0.7' });
      expect(taken).not.toHaveProperty('meshRefusal');
      expect(addressed).toEqual([
        expect.objectContaining({ id: deviceId, ownerId: 'bo', meshRefusal: refused?.meshRefusal }),
        expect.objectContaining({ id: deviceId, ownerId: 'bo', meshIp: '100.64.0.7' }),
      ]);
      expect(addressed[0]).not.toHaveProperty('meshIp');
      expect(addressed[1]).not.toHaveProperty('meshRefusal');
    });

    it('leaves the record as it was while the private network cannot be asked, and says why it could not check when the network refuses to answer', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mesh.meshAddresses.mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
      await machines.recordMeshIp(deviceId, '100.64.0.7');
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('could not be asked just now'));
      warned.mockRestore();
      expect(await stored(deviceId)).not.toHaveProperty('meshIp');
      mesh.meshAddresses.mockRejectedValueOnce(Object.assign(new Error('Failed to list Headscale nodes: HTTP 401'), { status: 401 }));
      await expect(machines.recordMeshIp(deviceId, '100.64.0.7')).rejects.toThrow('the private network refused to say which addresses are its owner\'s');
      expect(await stored(deviceId)).not.toHaveProperty('meshIp');
    });

    it('refuses to take a mesh address it has no private network to check against', async () => {
      const machines = accounts({ mesh: undefined });
      const { deviceId } = await joined(accounts());
      await expect(machines.recordMeshIp(deviceId, '100.64.0.7')).rejects.toThrow('cannot be checked');
      expect(await stored(deviceId)).not.toHaveProperty('meshIp');
    });

    it('stops trusting a mesh address once the private network no longer gives it to the person, showing them why and telling its Koala, and keeps one it still gives', async () => {
      const machines = accounts();
      const { deviceId } = await joined(machines);
      const unaddressed = await stored(deviceId);
      await machines.checkMeshAddress(unaddressed!);
      expect(mesh.meshAddresses).not.toHaveBeenCalled();
      await machines.recordMeshIp(deviceId, '100.64.0.9');
      addressed = [];
      browsersTold = [];
      followers.changed.mockClear();

      await machines.checkMeshAddress((await stored(deviceId))!);
      expect((await stored(deviceId))?.meshIp).toBe('100.64.0.9');
      expect(addressed).toEqual([]);
      expect(browsersTold).toEqual([]);

      mesh.meshAddresses.mockResolvedValue(['100.64.0.7']);
      await machines.checkMeshAddress((await stored(deviceId))!);
      const [lost] = await machines.listOnline('bo');
      expect(lost).not.toHaveProperty('meshIp');
      expect(lost?.meshRefusal).toEqual({ reason: 'Koala\'s private network no longer gives 100.64.0.9 to one of your machines, so Koala stopped trusting it as this machine\'s address', at: clock.toISOString() });
      expect(addressed).toEqual([expect.objectContaining({ id: deviceId, ownerId: 'bo', meshRefusal: lost?.meshRefusal })]);
      expect(addressed[0]).not.toHaveProperty('meshIp');
      expect(browsersTold).toEqual(['bo']);
      expect(followers.changed).toHaveBeenCalledWith('bo');
    });
  });

  describe('putting Koala on one of the person\'s machines', () => {
    const placing = () => {
      const started: Array<[string, string, unknown]> = [];
      const cancelled: string[] = [];
      const machines = accounts({
        installs: {
          start: async (ownerId, device, name, refused) => {
            started.push([ownerId, device.id, name]);
            if (device.meshIp) return { ok: true, value: { installId: `install-${started.length}` } };
            const refusal = { ok: false as const, status: 409 as const, error: `${device.name} is not on your private network yet; Koala is put on it once it is` };
            await refused?.(refusal);
            return refusal;
          },
          machineRemoved: async (deviceId) => { cancelled.push(deviceId); },
          unregisteredOn: async () => undefined,
        },
      });
      return { machines, started, cancelled };
    };

    it('asks for Koala through the join command when the person has none, and starts putting it there once the machine is on the mesh', async () => {
      const { machines, started } = placing();
      const { code } = await machines.createJoinCode('bo', 'bobby');
      const joined = await machines.join(code, { hostname: 'desk', rootDir: '/home/bo/koala' });
      if (!joined.ok) throw new Error(joined.error);
      const id = joined.value.deviceId;
      const wanted = (await stored(id))?.koalaWanted;
      expect(wanted?.name).toBe('bobby');
      expect(wanted?.at, 'the want says when it was made, which names the install it asks for').toBeTruthy();
      expect(await machines.deliverKoala(id)).toMatchObject({ ok: false, status: 409 });
      expect((await stored(id))?.koalaWanted, 'a want not yet met is kept as it was, so asking again asks for the same install').toEqual(wanted);
      await machines.recordMeshIp(id, '100.64.0.7');
      expect(await machines.deliverKoala(id)).toEqual({ ok: true, value: { placing: true } });
      expect(started.at(-1)).toEqual(['bo', id, 'bobby']);
      expect((await stored(id))?.koalaWanted).toBeUndefined();
      expect(await machines.deliverKoala(id)).toEqual({ ok: true, value: { placing: false } });
      expect(started).toHaveLength(2);
    });

    it('stops waiting to put Koala on a machine whose mesh address Koala refused, saying why, rather than wait for an address that is not coming', async () => {
      const { machines, started } = placing();
      const { code } = await machines.createJoinCode('bo', 'bobby');
      const joined = await machines.join(code, { hostname: 'desk', rootDir: '/home/bo/koala' });
      if (!joined.ok) throw new Error(joined.error);
      const id = joined.value.deviceId;
      await machines.recordMeshIp(id, '100.64.0.66');
      expect(await machines.deliverKoala(id)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('desk is not on your private network: Koala\'s private network does not give 100.64.0.66') as unknown });
      expect(started).toEqual([]);
      const kept = await stored(id);
      expect(kept?.koalaWanted).toBeUndefined();
      expect(kept?.koalaRefused?.reason).toContain('does not give 100.64.0.66 to one of your machines');
    });

    it('keeps the want while Temporal does not answer, and shows the person Temporal\'s state, since when and why, on the machine', async () => {
      const waiting = { dependency: 'temporal' as const, name: 'Temporal', since: '2026-12-09T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' };
      let down = true;
      const waits = accounts({ installs: { start: async () => (down ? { ok: false as const, status: 503 as const, error: 'root puts Koala on desk once Temporal answers', waiting } : { ok: true as const, value: { installId: 'i1' } }), machineRemoved: async () => undefined, unregisteredOn: async () => undefined } });
      const { deviceId } = await joined(waits, 'bo', { hostname: 'desk', rootDir: '/x' });
      await waits.recordMeshIp(deviceId, '100.64.0.7');
      await waits.putKoalaOn('bo', deviceId, 'bobby');
      expect((await waits.listOnline('bo'))[0]).toMatchObject({ koalaWanted: true, koalaWaiting: waiting });
      down = false;
      await waits.deliverWanted();
      const placed = (await waits.listOnline('bo'))[0];
      expect(placed).toMatchObject({ koalaWanted: false });
      expect(placed).not.toHaveProperty('koalaWaiting');
    });

    it('keeps a refused placement on the machine with its reason, and putting Koala there again asks again', async () => {
      const refusing = accounts({ installs: { start: async (_owner, _device, _name, refused) => {
        const refusal = { ok: false as const, status: 409 as const, error: '"bobby" is taken' };
        await refused?.(refusal);
        return refusal;
      }, machineRemoved: async () => undefined, unregisteredOn: async () => undefined } });
      const { deviceId } = await joined(refusing, 'bo', { hostname: 'desk', rootDir: '/x' });
      await refusing.recordMeshIp(deviceId, '100.64.0.7');
      browsersTold = [];
      expect(await refusing.putKoalaOn('bo', deviceId, 'bobby')).toMatchObject({ ok: false, error: '"bobby" is taken' });
      expect(browsersTold).toEqual(['bo']);
      const [listed] = await refusing.listOnline('bo');
      expect(listed).toMatchObject({ koalaWanted: false, koalaRefused: { reason: '"bobby" is taken', at: clock.toISOString() } });
      const { machines: placingNow } = placing();
      expect(await placingNow.putKoalaOn('bo', deviceId, 'bobbie')).toEqual({ ok: true, value: { placing: true } });
      expect((await placingNow.listOnline('bo'))[0]).not.toHaveProperty('koalaRefused');
    });

    it('asks for Koala again when the command runs again on the machine whose Koala never registered at root, and not on one whose Koala did', async () => {
      let unregistered: string | undefined = 'bobby';
      const machines = accounts({ installs: { start: async () => ({ ok: true as const, value: { installId: 'i1' } }), machineRemoved: async () => undefined, unregisteredOn: async (deviceId) => (deviceId === desk ? unregistered : undefined) } });
      const first = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/home/me/koala' });
      const desk = first.deviceId;
      const { code } = await machines.createJoinCode('bo');
      const again = await machines.join(code, { hostname: 'desk', rootDir: '/home/me/koala', replaces: await keyProof(desk) });
      expect(again.ok && again.value.deviceId).toBe(desk);
      expect((await stored(desk))?.koalaWanted).toEqual({ name: 'bobby', at: clock.toISOString() });
      await db.machines.updateLocalAgentDevice(desk, { unset: ['koalaWanted'] });
      unregistered = undefined;
      const { code: third } = await machines.createJoinCode('bo');
      await machines.join(third, { hostname: 'desk', rootDir: '/home/me/koala', replaces: await keyProof(desk) });
      expect((await stored(desk))?.koalaWanted).toBeUndefined();
    });

    it('starts the install for a machine that is offline, to be asked of it once it connects, never puts Koala on another person\'s machine, and stops the install when the machine is removed', async () => {
      const { machines, started, cancelled } = placing();
      const { deviceId } = await joined(machines, 'bo', { hostname: 'desk', rootDir: '/x' });
      await machines.recordMeshIp(deviceId, '100.64.0.7');
      expect(await machines.putKoalaOn('bo', deviceId, 'bobby')).toEqual({ ok: true, value: { placing: true } });
      expect(started).toEqual([['bo', deviceId, 'bobby']]);
      expect(await machines.putKoalaOn('cy', deviceId, 'cyril')).toMatchObject({ ok: false, status: 404 });
      expect((await machines.listOnline('bo')).map((machine) => [machine.id, machine.online, machine.koalaWanted])).toEqual([[deviceId, false, false]]);
      mesh.removeNode.mockResolvedValue(undefined);
      expect(await machines.remove('bo', deviceId)).toBe(true);
      expect(cancelled).toEqual([deviceId]);
    });
  });
}
