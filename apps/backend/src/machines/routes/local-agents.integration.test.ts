import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import type { Socket } from 'socket.io';
import { MACHINE_MODELS_LIST, MACHINE_MODELS_REMOVE } from '@koala/engine-core/downloaded-models';
import { listCachedModels, removeCachedModel } from '../../../../local-agent/src/model-cache.js';
import { localAgentsRouter } from './local-agents.js';
import { machinesRouter } from './machines.js';
import { mountRouter, type Harness, TEST_USER } from '../../platform/routes/test-harness.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { askDevice, dropDevice, localAgentStatus, registerDevice, tellDevice, unregisterDevice } from '../lib/local-agent-registry.js';
import { ProjectRepoService } from '../../projects/services/ProjectRepoService.js';
import { unexpectedRefusals } from '../../projects/testing/project-repo-behaviour.js';
import { MachineService } from '../services/MachineService.js';
import { SecurityEvents } from '../../accounts/index.js';
import { MachineAccounts } from '../services/MachineAccounts.js';
import { machineClientsAt, machineSignInKey, machineTokenAt } from '../../instances/testing/registration-code.js';
import type { GiteaService } from '../../projects/services/GiteaService.js';

const DATA_KEY = 'test-secret';
const URL_OF_KOALA = 'https://koala.example';

let service: MachineService | undefined;
let accounts: MachineAccounts | undefined;
const meshRemoved: { ownerId: string; meshIp: string }[] = [];
const machinesOf = (db: Database, mesh = 'https://mesh.koala.test', now?: () => Date) => {
  const machines: MachineService = new MachineService({
    store: db.machines,
    devices: { status: localAgentStatus, tell: tellDevice, ask: askDevice, drop: dropDevice },
    projects: new ProjectRepoService(db, {} as GiteaService, DATA_KEY, undefined, { refusals: unexpectedRefusals }),
    deployments: () => db.infrastructure.getDeployments(),
    accounts: { createJoinCode: (ownerId) => made.createJoinCode(ownerId), remove: (ownerId, id) => made.remove(ownerId, id) },
  });
  const made: MachineAccounts = new MachineAccounts({
    ...(now ? { now } : {}),
    store: db.machines,
    security: new SecurityEvents({ store: db.accounts }),
    clients: machineClientsAt(db),
    settings: { url: URL_OF_KOALA, meshLoginServer: mesh },
    koala: { of: async () => ({ url: URL_OF_KOALA, audience: 'inst-1' }), machineAddress: async () => undefined },
    followers: { joined: (machine) => machines.adopt(machine), removed: (machine) => machines.forget(machine), changed: async () => undefined },
    toOwner: { machinesChanged: () => undefined },
    toMachines: { removed: () => false, koala: () => false },
    mesh: { createPreAuthKey: async (ownerId) => ({ key: `preauth-for-${ownerId}` }), removeNode: async (ownerId, meshIp) => { meshRemoved.push({ ownerId, meshIp }); }, meshAddresses: async () => ['100.64.0.9'] },
  });
  service = machines;
  accounts = made;
  return { machines, accounts: made };
};

const harness: Harness = await mountRouter({
  prefix: '/api',
  router: async (db: Database) => {
    const { Router } = await import('express');
    const router = Router();
    const { machines, accounts: joins } = machinesOf(db);
    router.use('/mesh/local-agents', localAgentsRouter({ machines }));
    router.use('/machines', machinesRouter({ accounts: joins, bundle: { path: async () => { throw new Error('not in this test'); }, sha256: async () => 'a'.repeat(64) } }));
    return router;
  },
});

afterAll(async () => { await harness.close(); });

const post = (path: string, body: unknown) => fetch(harness.url(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

interface FakeDevice { socket: Socket; emitted: { event: string; payload: unknown }[]; disconnected: () => boolean }

const connect = (id: string, answers: Record<string, unknown> = {}): FakeDevice => {
  const emitted: FakeDevice['emitted'] = [];
  let disconnected = false;
  const socket = {
    connected: true,
    disconnect: () => { disconnected = true; return socket; },
    once: () => socket,
    off: () => socket,
    emit: (event: string, payload: unknown, ack?: (answer: unknown) => void) => {
      emitted.push({ event, payload });
      const responder = answers[event];
      if (ack) {
        if (typeof responder === 'function') {
          void Promise.resolve((responder as (arg: unknown) => unknown)(payload)).then(ack);
        } else {
          ack(responder);
        }
      }
      return true;
    },
  } as unknown as Socket;
  registerDevice(id, TEST_USER.id, '/x', socket);
  return { socket, emitted, disconnected: () => disconnected };
};

describe('adding a machine with the command from My Machines', () => {
  it('gives a one-line command whose code joins the machine to the account once', async () => {
    const made = await post('/api/mesh/local-agents/join-code', {});
    expect(made.status).toBe(201);
    const { code, command, expiresAt } = await made.json() as { code: string; command: string; expiresAt: string };
    expect(command).toBe(`curl -fsSL ${URL_OF_KOALA}/machine.sh | sh -s -- ${code}`);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

    const joined = await post('/api/machines/join', { code, hostname: 'laptop', rootDir: '/home/me/koala', os: 'Linux x86_64' });
    expect(joined.status).toBe(200);
    const { env } = await joined.json() as { env: Record<string, string> };
    expect(env).toMatchObject({ KOALA_ROOT_URL: URL_OF_KOALA, KOALA_ROOT_DIR: '/home/me/koala', MESH_LOGIN_SERVER: 'https://mesh.koala.test', MESH_AUTH_KEY: 'preauth-for-test-user' });

    const device = (await harness.db.machines.getLocalAgentDevices()).find((candidate) => candidate.id === env.KOALA_DEVICE_ID)!;
    expect(device).toMatchObject({ ownerId: TEST_USER.id, name: 'laptop', rootDir: '/home/me/koala', os: 'Linux x86_64' });
    expect(device).not.toHaveProperty('tokenEnc');
    expect(device).not.toHaveProperty('tokenHash');
    expect(env).not.toHaveProperty('KOALA_DEVICE_TOKEN');
    expect(JSON.stringify(device)).not.toContain(env.KOALA_REGISTRATION_TOKEN);
    const project = (await harness.db.projects.getProjects()).find((candidate) => candidate.executionTarget?.kind === 'local-device' && candidate.executionTarget.deviceId === device.id);
    expect(project?.name).toBe('laptop - koala');

    const again = await post('/api/machines/join', { code, hostname: 'other', rootDir: '/x' });
    expect(again.status).toBe(401);
    expect(await again.text()).toBe('that command has expired or was already used: make a new one on My Machines');
  });

  it('replaces the machine it ran on before when the command runs there again, keeping what was set on it', async () => {
    const codeOf = async () => (await (await post('/api/mesh/local-agents/join-code', {})).json() as { code: string }).code;
    const first = await (await post('/api/machines/join', { code: await codeOf(), hostname: 'desk', rootDir: '/home/me/koala' })).json() as { deviceId: string; env: Record<string, string> };
    const before = (await harness.db.machines.getLocalAgentDevices()).find((device) => device.id === first.deviceId)!;
    await harness.db.machines.saveLocalAgentDevice({ ...before, manualAgents: [{ id: 'pi', command: 'pi', args: ['--rpc'] }] });
    const projects = (await harness.db.projects.getProjects()).length;

    await harness.db.machines.updateLocalAgentDevice(first.deviceId, { set: { signIn: machineSignInKey() } });
    const again = await (await post('/api/machines/join', { code: await codeOf(), hostname: 'desk', rootDir: '/home/me/work', replaces: await machineTokenAt(harness.db, first.deviceId) })).json() as { deviceId: string; env: Record<string, string> };

    expect(again.deviceId).toBe(first.deviceId);
    const devices = (await harness.db.machines.getLocalAgentDevices()).filter((device) => device.name === 'desk');
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ rootDir: '/home/me/work', createdAt: before.createdAt, manualAgents: [{ id: 'pi', command: 'pi', args: ['--rpc'] }] });
    expect(devices[0]).not.toHaveProperty('signIn');
    expect(again.env.KOALA_REGISTRATION_TOKEN).not.toBe(first.env.KOALA_REGISTRATION_TOKEN);
    expect((await harness.db.projects.getProjects()).length).toBe(projects);

    const stranger = await (await post('/api/machines/join', { code: await codeOf(), hostname: 'desk', rootDir: '/home/me/koala', replaces: 'not-a-token-of-yours' })).json() as { deviceId: string };
    expect(stranger.deviceId).not.toBe(first.deviceId);
  });

  it('refuses a code it never gave, and a folder that is not a full path', async () => {
    expect((await post('/api/machines/join', { code: 'made-up', rootDir: '/x' })).status).toBe(401);
    const { code } = await (await post('/api/mesh/local-agents/join-code', {})).json() as { code: string };
    const relative = await post('/api/machines/join', { code, rootDir: 'koala' });
    expect(relative.status).toBe(400);
    expect((await post('/api/machines/join', { code, rootDir: '/home/me/koala' })).status).toBe(200);
  });

  it('hands a machine a key to the private network when this Koala has one', async () => {
    const meshed = machinesOf(harness.db, 'https://mesh.koala.example').accounts;
    const { code } = await meshed.createJoinCode(TEST_USER.id);
    const joined = await meshed.join(code, { hostname: 'box', rootDir: '/srv/koala' });
    expect(joined.ok && joined.value.env).toMatchObject({ MESH_LOGIN_SERVER: 'https://mesh.koala.example', MESH_AUTH_KEY: `preauth-for-${TEST_USER.id}` });
  });
});

describe('a machine\'s agents on My Machines', () => {
  it('lists only the person\'s own machines, with what each machine found and whether it is connected', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-mine', ownerId: TEST_USER.id, name: 'Mine', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-theirs', ownerId: 'someone-else', name: 'Theirs', rootDir: '/y', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    const mineSocket = connect('dev-mine').socket;
    await service!.recordAgents('dev-mine', { agents: [
      { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', command: '/usr/bin/gemini', args: ['--acp'], name: 'Gemini CLI', version: '0.61.0', signIn: ['Log in with Google'] },
      { id: 'claude', title: 'Claude Code', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/claude-agent-acp' },
      { id: 'Not An Id', title: 'x', state: 'ready', source: 'found' },
    ] });

    const body = await (await fetch(harness.url('/api/mesh/local-agents'))).json() as { id: string; online: boolean; agents: { id: string }[]; tokenEnc?: string }[];
    expect(body.map((device) => device.id)).toContain('dev-mine');
    expect(body.map((device) => device.id)).not.toContain('dev-theirs');
    const mine = body.find((device) => device.id === 'dev-mine')!;
    expect(mine.online).toBe(true);
    expect(mine.tokenEnc).toBeUndefined();
    expect(mine.agents.map((agent) => agent.id)).toEqual(['gemini', 'claude']);
    unregisterDevice('dev-mine', mineSocket);
  });

  it('keeps agents added by hand, tells the machine to look again, and refuses ones it cannot run', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-hand', ownerId: TEST_USER.id, name: 'Hand', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    const device = connect('dev-hand');
    const put = (agents: unknown) => fetch(harness.url('/api/mesh/local-agents/dev-hand/agents'), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agents }) });

    const saved = await put([{ id: 'antigravity', title: 'Antigravity', command: '/opt/agy/agy_acp_server.par', args: ['--uid='] }]);
    expect(saved.status).toBe(200);
    expect((await saved.json() as { manualAgents: unknown[] }).manualAgents).toEqual([{ id: 'antigravity', title: 'Antigravity', command: '/opt/agy/agy_acp_server.par', args: ['--uid='] }]);
    expect(device.emitted.map((entry) => entry.event)).toEqual(['agents:changed']);
    expect((await service!.agentSettings('dev-hand')).manual).toHaveLength(1);

    const refused = await put([{ id: 'antigravity', command: '' }]);
    expect(refused.status).toBe(400);
    expect((await refused.json() as { error: string }).error).toBe('antigravity needs the command that starts it');
    expect((await put([{ id: 'a', command: 'x' }, { id: 'a', command: 'y' }])).status).toBe(400);
    expect((await fetch(harness.url('/api/mesh/local-agents/dev-theirs/agents'), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agents: [] }) })).status).toBe(404);
  });

  it('keeps the folders the machine\'s owner hides, tells the machine to look again, and refuses a system folder and anyone else, whoever they work with', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-hide', ownerId: TEST_USER.id, name: 'Hide', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    const device = connect('dev-hide');
    const hide = (machine: string, folders: unknown) => fetch(harness.url(`/api/mesh/local-agents/${machine}/hidden-folders`), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folders }) });

    const saved = await hide('dev-hide', ['~/clients']);
    expect(saved.status).toBe(200);
    expect((await saved.json() as { hiddenFolders: unknown }).hiddenFolders).toEqual(['~/clients']);
    expect(device.emitted.map((entry) => entry.event)).toEqual(['agents:changed']);
    expect((await service!.agentSettings('dev-hide')).hiddenFolders).toEqual(['~/clients']);

    const refused = await hide('dev-hide', ['/usr']);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: '/usr cannot be hidden: every program on the machine needs it' });

    const theirs = await hide('dev-theirs', []);
    expect(theirs.status).toBe(404);
    expect(await theirs.json()).toEqual({ error: 'no such machine' });
  });

  it('keeps how an agent signs in on the machine, tells the machine to look again, and refuses a way the agent does not offer', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-sign', ownerId: TEST_USER.id, name: 'Sign', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    await service!.recordAgents('dev-sign', { agents: [
      { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] },
    ] });
    const device = connect('dev-sign');
    const choose = (machine: string, method: unknown) => fetch(harness.url(`/api/mesh/local-agents/${machine}/agents/antigravity/sign-in`), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method }) });

    const chosen = await choose('dev-sign', 'oauth-personal');
    expect(chosen.status).toBe(200);
    expect((await chosen.json() as { agentSignIns: unknown }).agentSignIns).toEqual({ antigravity: 'oauth-personal' });
    expect(device.emitted.map((entry) => entry.event)).toEqual(['agents:changed']);

    const refused = await choose('dev-sign', 'vertex');
    expect(refused.status).toBe(400);
    expect((await refused.json() as { error: string }).error).toBe('Antigravity on Sign does not sign in with vertex (it offers Log in with Google)');
    expect((await choose('dev-theirs', 'oauth-personal')).status).toBe(404);
  });

  it('installs an adapter only for an agent that needs one, by asking the machine', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-adapter', ownerId: TEST_USER.id, name: 'Adapter', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    await service!.recordAgents('dev-adapter', { agents: [
      { id: 'claude', title: 'Claude Code', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/claude-agent-acp' },
      { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found' },
      { id: 'goose', title: 'Goose', state: 'needs-adapter', source: 'found', adapter: 'Goose', reason: 'Goose is not installed here, and Koala can install it' },
    ] });
    const install = (agent: string) => fetch(harness.url(`/api/mesh/local-agents/dev-adapter/agents/${agent}/install`), { method: 'POST' });

    const offline = await install('claude');
    expect(offline.status).toBe(409);
    expect((await offline.json() as { error: string }).error).toBe('Adapter is not connected, so nothing can be installed on it');

    const device = connect('dev-adapter', { 'agents:install': { ok: true, output: 'added 1 package' } });
    const installed = await install('claude');
    expect(installed.status).toBe(200);
    expect(await installed.json()).toEqual({ ok: true, output: 'added 1 package' });
    expect(device.emitted).toEqual([{ event: 'agents:install', payload: { id: 'claude' } }]);

    const goose = await install('goose');
    expect(goose.status).toBe(200);
    expect(device.emitted.at(-1)).toEqual({ event: 'agents:install', payload: { id: 'goose' } });

    expect((await install('gemini')).status).toBe(409);
  });

  it('removes a machine the person owns and no one else\'s', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-delete-me', ownerId: TEST_USER.id, name: 'Bye', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-not-mine', ownerId: 'someone-else', name: 'Not mine', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    expect((await fetch(harness.url('/api/mesh/local-agents/dev-delete-me'), { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(harness.url('/api/mesh/local-agents/dev-not-mine'), { method: 'DELETE' })).status).toBe(404);
    const left = (await harness.db.machines.getLocalAgentDevices()).map((device) => device.id);
    expect(left).not.toContain('dev-delete-me');
    expect(left).toContain('dev-not-mine');
  });

  it('removing a machine closes its connection here, root alone telling it to forget its token, takes it off the mesh and deletes the project it was added with', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'dev-gone', ownerId: TEST_USER.id, name: 'Gone', rootDir: '/x', tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z' });
    await harness.db.projects.saveProject({ id: 'proj-of-gone', name: 'Gone - x', ownerId: TEST_USER.id, appType: 'local', executionTarget: { kind: 'local-device', deviceId: 'dev-gone' }, roles: [], createdAt: '2026-01-01T00:00:00Z' });
    await harness.db.projects.saveProject({ id: 'proj-kept', name: 'Kept', ownerId: TEST_USER.id, appType: 'local', executionTarget: { kind: 'local-device', deviceId: 'dev-other' }, roles: [], createdAt: '2026-01-01T00:00:00Z' });
    await harness.db.projects.saveTree({ id: 'tree-on-gone', ownerId: TEST_USER.id, name: 't', projectIds: ['proj-of-gone', 'proj-kept'], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' } as never);
    const device = connect('dev-gone');
    await accounts!.recordMeshIp('dev-gone', '100.64.0.9');
    await accounts!.recordMeshIp('dev-gone', '10.0.0.1');
    expect((await harness.db.machines.getLocalAgentDevices()).find((entry) => entry.id === 'dev-gone')?.meshIp).toBe('100.64.0.9');

    expect((await fetch(harness.url('/api/mesh/local-agents/dev-gone'), { method: 'DELETE' })).status).toBe(200);

    expect(device.emitted.map((entry) => entry.event)).not.toContain('machine:removed');
    expect(device.disconnected()).toBe(true);
    expect(localAgentStatus('dev-gone').online).toBe(false);
    expect(meshRemoved).toEqual([{ ownerId: TEST_USER.id, meshIp: '100.64.0.9' }]);
    const projects = (await harness.db.projects.getProjects()).map((project) => project.id);
    expect(projects).not.toContain('proj-of-gone');
    expect(projects).toContain('proj-kept');
    expect((await harness.db.projects.getTrees()).find((tree) => tree.id === 'tree-on-gone')?.projectIds).toEqual(['proj-kept']);
  });

  it('lists downloaded models on a machine with app usage and removes unused ones from disk while refusing models still in use', async () => {
    const cacheRoot = await mkdtemp(path.join(tmpdir(), 'koala-local-agents-models-'));
    try {
      const usedDir = path.join(cacheRoot, 'vllm-model-cache', 'acme-tiny');
      const spareDir = path.join(cacheRoot, 'vllm-model-cache', 'acme-spare');
      await mkdir(usedDir, { recursive: true });
      await mkdir(spareDir, { recursive: true });
      await writeFile(path.join(usedDir, 'weights.bin'), Buffer.alloc(400));
      await writeFile(`${usedDir}.complete`, '');
      await writeFile(path.join(spareDir, 'weights.bin'), Buffer.alloc(200));

      await harness.db.machines.saveLocalAgentDevice({
        id: 'dev-models', ownerId: TEST_USER.id, name: 'Rig', rootDir: '/x', createdAt: '2026-01-01T00:00:00Z',
      });
      await harness.db.infrastructure.saveDeployment({
        id: 'dep-vllm', name: 'qwen', clusterId: 'machine-dev-models', ownerId: TEST_USER.id,
        strategy: 'native', status: 'running', appType: 'vllm', vllmModel: 'acme/tiny',
      });

      expect((await fetch(harness.url('/api/mesh/local-agents/dev-models/models'))).status).toBe(409);

      const device = connect('dev-models', {
        [MACHINE_MODELS_LIST]: (payload: { extraCaches?: string[] }) => listCachedModels(cacheRoot, payload?.extraCaches ?? []),
        [MACHINE_MODELS_REMOVE]: (payload: { cache?: unknown; folder?: unknown }) => removeCachedModel(cacheRoot, payload?.cache, payload?.folder),
      });
      try {
        const listed = await fetch(harness.url('/api/mesh/local-agents/dev-models/models'));
        expect(listed.status).toBe(200);
        expect(await listed.json()).toMatchObject({
          totalBytes: 600,
          models: [
            { cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 400, complete: true, usedBy: [{ id: 'dep-vllm', name: 'qwen', appType: 'vllm', model: 'acme/tiny' }] },
            { cache: 'vllm-model-cache', folder: 'acme-spare', sizeBytes: 200, complete: false, usedBy: [] },
          ],
        });

        const refused = await fetch(harness.url('/api/mesh/local-agents/dev-models/models/vllm-model-cache/acme-tiny'), { method: 'DELETE' });
        expect(refused.status).toBe(409);
        expect((await refused.json() as { error: string }).error).toContain('still used by qwen');

        const removed = await fetch(harness.url('/api/mesh/local-agents/dev-models/models/vllm-model-cache/acme-spare'), { method: 'DELETE' });
        expect(removed.status).toBe(200);
        expect(await removed.json()).toEqual({ removed: true });

        const after = await (await fetch(harness.url('/api/mesh/local-agents/dev-models/models'))).json() as { totalBytes: number; models: Array<{ folder: string }> };
        expect(after.totalBytes).toBe(400);
        expect(after.models.map((m) => m.folder)).toEqual(['acme-tiny']);
      } finally {
        unregisterDevice('dev-models', device.socket);
      }
    } finally {
      await rm(cacheRoot, { recursive: true, force: true });
    }
  });
});

describe('running the command again', () => {
  const devices = () => harness.db.machines.getLocalAgentDevices();
  const codeOf = async () => ((await (await post('/api/mesh/local-agents/join-code', {})).json()) as { code: string }).code;

  it('replaces a machine whose key has lived its 90 days, rather than adding a second', async () => {
    const machines = machinesOf(harness.db).accounts;
    const joined = await machines.join(await codeOf(), { hostname: 'old', rootDir: '/srv/old' });
    const id = joined.ok ? joined.value.deviceId : '';
    await harness.db.machines.updateLocalAgentDevice(id, { set: { signIn: { ...machineSignInKey(), since: '2020-01-01T00:00:00.000Z' } } });
    const proof = await machineTokenAt(harness.db, id);
    expect(await machineClientsAt(harness.db).machineCaller(proof)).toBeUndefined();
    const again = await machines.join(await codeOf(), { hostname: 'old', rootDir: '/srv/old', replaces: proof });
    expect(again.ok && again.value.deviceId).toBe(id);
    expect((await devices()).filter((device) => device.name === 'old')).toHaveLength(1);
  });
});
