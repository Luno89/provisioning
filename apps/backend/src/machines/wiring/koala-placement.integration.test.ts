import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { koalaInstallProgressPath, type PlacedKoala } from '@koala/engine-core/koala-install';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { linkToRoot, type RootLink } from '../../../../local-agent/src/root-link.js';
import { installNotesAt, koalaPlacements, placedFrom, type KoalaPlacements } from '../../../../local-agent/src/koala-install.js';
import { hostCluster, type MachineHost } from '../../../../local-agent/src/machine-cluster.js';
import { IdleGate } from '../../../../local-agent/src/idle-gate.js';
import { rootProgress } from '../../../../local-agent/src/root-progress.js';
import { followInstall } from '../../../../local-agent/src/join/follow-install.js';
import { emptiedEachTime, testDatabase } from '../../platform/lib/test-database.js';
import type { MongoDB } from '../../platform/lib/mongo-db.js';
import { instanceIdFor } from '../../instances/services/InstanceService.js';
import { koalaInstallWorkflowId } from '../../instances/lib/koala-installs.js';
import { InstanceReporter } from '../../instances/services/InstanceReporter.js';
import { reopening } from '@koala/engine-core/reopening';
import type { MachineAccounts } from '../services/MachineAccounts.js';
import { until, untilWhile } from '../testing/wiring-world.js';
import { installWorkflowWorld, placingRoot, type InstallWorkflowWorld, type PlacingRoot } from '../testing/placing-root.js';
import { tokenOfInstance } from '../../instances/testing/placed-koala.js';
import { machineSignInKey, machineTokenAt } from '../../instances/testing/registration-code.js';

const fresh = await emptiedEachTime();
const TOKEN = 'the-desk-token-0123456789-0123456789';

let temporal: InstallWorkflowWorld;
let db: MongoDB;
let world: PlacingRoot;
let url = '';
let accounts: MachineAccounts;
let temporalDown = false;
const links: RootLink[] = [];

let current: () => MongoDB = () => { throw new Error('no database yet'); };

beforeAll(async () => {
  temporal = await installWorkflowWorld(() => current());
});

afterAll(async () => {
  await temporal?.close();
});

const deskOf = (store: MongoDB) => store.machines.saveLocalAgentDevice({ id: 'desk', ownerId: 'bo', name: 'desk', rootDir: '/home/bo/koala', createdAt: '2026-11-05T00:00:00Z', signIn: machineSignInKey(), koalaWanted: { name: 'bobby' } });

beforeEach(async () => {
  db = await fresh();
  current = () => db;
  temporalDown = false;
  world = await placingRoot({ db, workflows: temporal.workflows(() => temporalDown), rootUrlIsServed: true });
  ({ url, accounts } = world);
  await deskOf(db);
  world.headscale.joinNode('platform-bo', ['100.64.0.7']);
});

afterEach(async () => {
  for (const link of links.splice(0)) link.close();
  await world.close();
});

const keyToken = (store: MongoDB = db) => () => machineTokenAt(store, 'desk');
const agentOf = (rootUrl: string, onPlaceKoala: (raw: unknown) => boolean, store: MongoDB = db, onStopKoala?: (raw: unknown) => void, onConnect?: () => void) => {
  const link = linkToRoot({
    rootUrl, client: { token: keyToken(store), freshToken: keyToken(store) }, meshIp: async () => '100.64.0.7',
    onKoala: () => undefined, onRemoved: () => undefined, onPlaceKoala, onStopKoala, ...(onConnect ? { onConnect } : {}), say: () => undefined,
  });
  links.push(link);
  return link;
};
const agent = (onPlaceKoala: (raw: unknown) => boolean, onStopKoala?: (raw: unknown) => void) => agentOf(url, onPlaceKoala, db, onStopKoala);

const handing = (handed: PlacedKoala[]) => (raw: unknown) => { const placed = placedFrom(raw); if (placed) handed.push(placed); return Boolean(placed); };
const reporting = (placed: PlacedKoala, at = url) => rootProgress(`${at}${koalaInstallProgressPath(placed.installId)}`, keyToken(), fetch, { waiting: () => undefined, reopening: reopening(1) });
const instanceOf = async () => (await db.instances.getInstances('bo'))[0]!;

const going = new AbortController().signal;

describe('Koala put on a machine by root\'s install workflow, the machine doing the work', () => {
  it('asks the machine the moment it connects on the mesh, records each stage it reports and each piece Koala sets up, and is ready with where Koala answers once the last piece is up', async () => {
    const handed: PlacedKoala[] = [];
    agent(handing(handed));
    const placed = await until(async () => handed[0]);
    expect(placed).toMatchObject({ instanceId: instanceIdFor('bo'), machineId: 'desk', meshAddress: '100.64.0.7', name: 'bobby', image: '100.64.0.1:5001/nowrinkles/app', installId: expect.any(String) as unknown });
    expect(await instanceOf()).toMatchObject({ status: 'installing', machineId: 'desk', install: { id: placed.installId, state: 'asked', imageTag: 'v1' } });
    expect((await db.machines.getLocalAgentDevices())[0]?.koalaWanted).toBeUndefined();

    const root = reporting(placed);
    await root.tell({ stage: 'cluster', title: 'Starting this machine\'s cluster', state: 'started' });
    await root.tell({ stage: 'cluster', title: 'Starting this machine\'s cluster', state: 'done' });
    await root.tell({ stage: 'koala', title: 'Putting Koala on this machine', state: 'started', line: 'waiting for job/instance-seed-1 runs' });
    await until(async () => ((await instanceOf()).install?.line ? true : undefined));
    expect(await instanceOf()).toMatchObject({ status: 'installing', detail: 'desk is putting Koala on itself: Putting Koala on this machine, waiting for job/instance-seed-1 runs', install: { state: 'installing', stage: 'koala' } });
    await root.tell({ stage: 'koala', title: 'Putting Koala on this machine', state: 'done', url: 'http://100.64.0.7:30320', revision: 1 });
    await until(async () => ((await instanceOf()).url ? true : undefined));
    expect(await instanceOf()).toMatchObject({ status: 'installing', detail: 'Koala on desk is setting itself up', url: 'http://100.64.0.7:30320', install: { state: 'installing' } });
    const koala = new InstanceReporter({ root: { url, instanceId: placed.instanceId, token: async () => tokenOfInstance(placed.instanceId) }, wait: reopening(1), log: () => undefined });
    expect(await koala.setup({ revision: 1, run: 'run-1', progress: { stage: 'gitea', title: 'Gitea, your repositories and images', state: 'started', line: 'waiting for statefulset/gitea in gitea: 0 of 1 ready' } }, going)).toEqual({ ok: true });
    await until(async () => ((await instanceOf()).install?.stage === 'gitea' ? true : undefined));
    expect(await instanceOf()).toMatchObject({ status: 'installing', detail: 'Koala on desk is setting itself up: Gitea, your repositories and images, waiting for statefulset/gitea in gitea: 0 of 1 ready' });
    expect(await koala.setup({ revision: 1, run: 'run-1', progress: { stage: 'set-up', title: 'Koala is set up', state: 'done' } }, going)).toEqual({ ok: true });
    await until(async () => ((await instanceOf()).status === 'ready' ? true : undefined));
    expect(await instanceOf()).toMatchObject({ status: 'ready', url: 'http://100.64.0.7:30320', running: 'v1', install: { state: 'ready' }, setup: { revision: 1, state: 'up' } });
    expect(world.told.length > 3 && world.told.every((said) => JSON.stringify(said) === '{}')).toBe(true);
    await expect(root.tell({ stage: 'koala', title: 'Putting Koala on this machine', state: 'started' })).rejects.toThrow('root did not take this machine\'s progress (409): that install has ended ready');
  });

  it('shows the join on the machine each stage root records, from its own follow of the install, until Koala is ready', async () => {
    const handed: PlacedKoala[] = [];
    agent(handing(handed));
    const placed = await until(async () => handed[0]);
    const said: string[] = [];
    const following = followInstall({
      rootUrl: url, token: keyToken(), fetch, say: (line) => { said.push(line); }, section: (title) => { said.push(`# ${title}`); },
      interrupted: new AbortController().signal, reopening: reopening(1),
    });
    await untilWhile(following, () => (said.includes('# Putting Koala on this machine') ? true : undefined));
    const root = reporting(placed);
    await root.tell({ stage: 'koala', title: 'Putting Koala on this machine', state: 'started', line: 'waiting for job/instance-seed-1 runs' });
    await untilWhile(following, () => (said.includes('  waiting for job/instance-seed-1 runs') ? true : undefined));
    await root.tell({ stage: 'koala', title: 'Putting Koala on this machine', state: 'done', url: 'http://100.64.0.7:30320', revision: 1 });
    const koala = new InstanceReporter({ root: { url, instanceId: placed.instanceId, token: async () => tokenOfInstance(placed.instanceId) }, wait: reopening(1), log: () => undefined });
    expect(await koala.setup({ revision: 1, run: 'run-1', progress: { stage: 'set-up', title: 'Koala is set up', state: 'done' } }, going)).toEqual({ ok: true });
    expect(await following).toBe('ready');
    expect(said.at(-1)).toBe('Koala is ready at http://100.64.0.7:30320');
  });

  it('asks the machine again when it comes back before the install finished, and fails with the stage and why it reports', async () => {
    const handed: PlacedKoala[] = [];
    const first = agent(handing(handed));
    const placed = await until(async () => handed[0]);
    await reporting(placed).tell({ stage: 'cluster', title: 'Starting this machine\'s cluster', state: 'started' });
    first.close();
    agent(handing(handed));
    const again = await until(async () => handed[1]);
    expect(again.installId).toBe(placed.installId);
    expect(again.registrationCode, 'the machine may already have installed with the code it was first handed').toBe(placed.registrationCode);
    await reporting(again).tell({ stage: 'koala', title: 'Putting Koala on this machine', state: 'failed', why: 'job/instance-seed-2 failed: Mongo refused its password' });
    await until(async () => ((await instanceOf()).status === 'failed' ? true : undefined));
    expect(await instanceOf()).toMatchObject({ status: 'failed', detail: 'Putting Koala on desk stopped at Putting Koala on this machine: job/instance-seed-2 failed: Mongo refused its password', install: { state: 'failed', stage: 'koala', why: 'job/instance-seed-2 failed: Mongo refused its password' } });
  });

  it('fails an install whose agent died mid-stage with the stage it was at once the machine connects again, and puts Koala on again when the person asks', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'koala-install-notes-'));
    try {
      const notes = installNotesAt(path.join(dir, 'koala-installing'));
      const neverAnswers = new Promise<string>(() => undefined);
      const machine: MachineHost = { ...hostCluster(async () => '100.64.0.7', { koalaHere: path.join(dir, 'koala-here'), wantedAt: path.join(dir, 'cluster-wanted') }), run: () => neverAnswers };
      const placementsOf = (): KoalaPlacements => koalaPlacements({ cluster: machine, gate: new IdleGate(), helm: path.join(dir, 'agents-helm'), fetch, token: keyToken(), say: () => undefined, notes, reopening: reopening(1) });
      const dying = placementsOf();
      const first = agent((raw) => dying.place(raw));
      await until(async () => ((await db.instances.getInstances('bo'))[0]?.install?.stage === 'cluster' ? true : undefined));
      first.close();

      const handed: PlacedKoala[] = [];
      const back = placementsOf();
      agentOf(url, (raw) => { const placed = placedFrom(raw); if (placed) handed.push(placed); return back.place(raw); }, db, undefined, () => { void back.connected(); });
      const failed = await until(async () => { const instance = await instanceOf(); return instance.status === 'failed' ? instance : undefined; });
      expect(failed).toMatchObject({
        status: 'failed',
        detail: 'Putting Koala on desk stopped at Starting this machine\'s cluster: this machine\'s agent stopped before it finished',
        install: { state: 'failed', stage: 'cluster', why: 'this machine\'s agent stopped before it finished' },
      });
      expect(await notes.read()).toBeUndefined();

      const died = failed.install!.id;
      expect(await accounts.putKoalaOn('bo', 'desk')).toEqual({ ok: true, value: { placing: true } });
      const again = await until(async () => handed.find((placed) => placed.installId !== died));
      expect(await until(async () => { const instance = await instanceOf(); return instance.install?.id === again.installId && instance.install.stage === 'cluster' ? instance : undefined; })).toMatchObject({ status: 'installing', install: { state: 'installing' } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('hands the machine the same registration code for its install when root restarts during it', async () => {
    const handed: PlacedKoala[] = [];
    const first = agent(handing(handed));
    const placed = await until(async () => handed[0]);
    first.close();
    await world.close();
    world = await placingRoot({ db, workflows: temporal.workflows(() => temporalDown), rootUrlIsServed: true });
    world.headscale.joinNode('platform-bo', ['100.64.0.7']);
    ({ url, accounts } = world);
    const fromRestarted: PlacedKoala[] = [];
    agent(handing(fromRestarted));
    const again = await until(async () => fromRestarted[0]);
    expect(again.installId).toBe(placed.installId);
    expect(again.registrationCode).toBe(placed.registrationCode);
  });

  it('puts Koala on again, as a new install with a new registration code, when the command from My Machines runs again on the machine whose Koala never registered at root', async () => {
    const handed: PlacedKoala[] = [];
    const first = agent(handing(handed));
    const placed = await until(async () => handed[0]);
    await db.instances.updateInstall(placed.instanceId, placed.installId, { 'install.state': 'ready', status: 'ready', url: 'http://100.64.0.7:30320' });
    first.close();
    const { code } = await accounts.createJoinCode('bo');
    const rejoined = await fetch(`${url}/api/machines/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, hostname: 'desk', rootDir: '/home/bo/koala', replaces: await keyToken()() }) });
    expect(rejoined.status, await rejoined.clone().text()).toBe(200);
    expect((await db.machines.getLocalAgentDevices())[0]?.koalaWanted).toMatchObject({ name: 'bobby' });
    await db.machines.updateLocalAgentDevice('desk', { set: { signIn: machineSignInKey() } });
    agent(handing(handed));
    const again = await until(async () => handed[1]);
    expect(again).toMatchObject({ instanceId: placed.instanceId, machineId: 'desk', name: 'bobby' });
    expect(again.installId).not.toBe(placed.installId);
    expect(again.registrationCode).not.toBe(placed.registrationCode);
  });

  it('stops following the install when the machine is removed on the way, cancelling its workflow', async () => {
    const handed: PlacedKoala[] = [];
    agent(handing(handed));
    const placed = await until(async () => handed[0]);
    expect(await accounts.remove('bo', 'desk')).toBe(true);
    const workflow = temporal.env.client.workflow.getHandle(koalaInstallWorkflowId(placed.installId));
    expect(await until(async () => ((await workflow.describe()).status.name === 'CANCELLED' ? true : undefined))).toBe(true);
    expect(await db.machines.getLocalAgentDevices()).toEqual([]);
  });

  it('fails the install, saying why, and tells the owner, when root cannot start its workflow', async () => {
    temporalDown = true;
    agent(() => true);
    const failed = await until(async () => { const instance = (await db.instances.getInstances('bo'))[0]; return instance?.install?.state === 'failed' ? instance : undefined; });
    expect(failed).toMatchObject({ status: 'failed', detail: 'root could not start putting Koala on desk: Temporal is not answering', install: { state: 'failed', why: 'root could not start putting Koala on desk: Temporal is not answering' } });
    expect((await db.machines.getLocalAgentDevices())[0]).toMatchObject({ koalaRefused: { reason: 'root could not start putting Koala on desk: Temporal is not answering' } });
    await until(async () => (world.told.length > 0 ? true : undefined));
  });

  it('hears only the machine the install is for, with its own token', async () => {
    const handed: PlacedKoala[] = [];
    agent(handing(handed));
    const placed = await until(async () => handed[0]);
    const TOKEN_NOW = await keyToken()();
    const post = (token: string | undefined, installId: string) => fetch(`${url}${koalaInstallProgressPath(installId)}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ stage: 'koala', title: 'Koala', state: 'started' }) });
    expect((await post(undefined, placed.installId)).status).toBe(401);
    expect((await post(TOKEN, placed.installId)).status).toBe(401);
    expect((await post(`${TOKEN_NOW}-not`, placed.installId)).status).toBe(401);
    expect((await post(TOKEN_NOW, 'another-install')).status).toBe(404);
    expect((await post(TOKEN_NOW, placed.installId)).status).toBe(204);
  });
});

describe('a machine following its install while root\'s database stops answering', () => {
  it('is cut off and says the connection to root dropped, and keeps following until the person stops watching', async () => {
    const own = await testDatabase();
    current = () => own;
    const alone = await placingRoot({ db: own, workflows: temporal.workflows() });
    try {
      await deskOf(own);
      alone.headscale.joinNode('platform-bo', ['100.64.0.7']);
      const handed: PlacedKoala[] = [];
      agentOf(alone.url, handing(handed), own);
      await until(async () => handed[0]);
      const said: string[] = [];
      const watching = new AbortController();
      const held = await keyToken(own)();
      const following = followInstall({
        rootUrl: alone.url, token: async () => held, fetch, say: (line) => { said.push(line); }, section: (title) => { said.push(`# ${title}`); },
        interrupted: watching.signal, reopening: reopening(20),
      });
      await untilWhile(following, () => (said.includes('# Putting Koala on this machine') ? true : undefined));
      await alone.sides.watched!.close();
      await own.close();
      alone.installs.wake('bo');
      await untilWhile(following, () => (said.some((line) => /^The connection to root dropped \(.+\); following again$/.test(line)) ? true : undefined));
      await untilWhile(following, () => (said.some((line) => /^root cannot be reached yet \(.+\); following again$/.test(line)) ? true : undefined));
      watching.abort(new Error('the person stopped watching'));
      expect(await following).toBe('interrupted');
    } finally {
      await own.init();
      await alone.close();
    }
  });
});
