import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, constants, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { temporal } from '@temporalio/proto';
import type { Socket } from 'socket.io';
import type { Socket as ClientSocket } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';
import { MACHINE_CLIENT_TOKEN } from '@koala/engine-core/machine-join';
import { MACHINE_MODELS_LIST, MACHINE_MODELS_REMOVE } from '@koala/engine-core/downloaded-models';
import { untilFound, waiting } from '@koala/engine-core/probed';
import { startWork, type AgentPlace } from './agent-work.js';
import { IdleGate } from './idle-gate.js';
import { installAgent, systemInstallDeps } from './agent-install.js';
import { AGENT_PINS, type AgentPins } from './agent-pins.js';
import { deviceQueue, startDeviceWorker } from './engine-worker.js';
import type { MachineHost } from './machine-cluster.js';
import { koalaAnsweringPayloads, temporalBehindTls } from './testing/temporal-world.js';
import { TAILSCALE_SOCKET } from '@koala/provision';
import { agentLog } from './agent-log.js';

const made = vi.hoisted(() => ({ sockets: [] as ClientSocket[] }));
vi.mock('./koala-access.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./koala-access.js')>();
  return { ...real, koalaSocket: (...args: Parameters<typeof real.koalaSocket>) => { const socket = real.koalaSocket(...args); made.sockets.push(socket); return socket; } };
});

const world = temporalBehindTls('koala-agent-work-');

const noKoalaK3s: MachineHost = {
  platform: 'linux',
  run: async (file) => {
    if (file === 'nvidia-smi') return 'NVIDIA GeForce RTX 3090, 24576\n';
    if (file === 'lspci') return 'Slot:\t01:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\tNVIDIA Corporation [10de]\nDevice:\tGA102 [GeForce RTX 3090] [2204]\nDriver:\tnvidia\n';
    throw Object.assign(new Error(`spawn ${file} ENOENT: this computer has no ${file}`), { code: 'ENOENT' });
  },
  follow: async (file) => { throw Object.assign(new Error(`spawn ${file} ENOENT: this computer has no ${file}`), { code: 'ENOENT' }); },
  exists: async () => false,
  read: async () => { throw new Error('nothing to read'); },
  list: async () => [],
  wanted: async () => undefined,
  isWanted: async () => false,
  holdKoala: async () => undefined,
  holdsKoala: async () => false,
  heldKoala: async () => undefined,
  letKoalaGo: async () => undefined,
  meshIp: async () => undefined,
  tailscaleSocket: TAILSCALE_SOCKET,
  metricsClient: async () => undefined,
  now: () => Date.now(),
  pause: (ms) => new Promise((done) => setTimeout(done, ms)),
  log: agentLog,
};

const placeHere = (stops: Array<() => void>, pins: () => AgentPins = () => AGENT_PINS, modelCacheRoot = path.join(world.rootDir, 'model-cache')): AgentPlace => ({
  agentDir: world.rootDir,
  modelCacheRoot,
  install: (install) => installAgent(install, { ...systemInstallDeps(), platform: 'linux', arch: 'x64', pins: pins() }),
  ownBundle: 'bundle-sha',
  service: undefined,
  cluster: noKoalaK3s,
  gate: new IdleGate(),
  discovery: () => ({ which: async () => undefined, exists: async () => false, refused: async () => undefined, probe: async () => { throw new Error('nothing to probe'); }, reach: (hides) => ({ hidden: [...hides], writable: [] }) }),
  agentsNotSetUp: async () => undefined,
  startDeviceWorker,
  onStop: (stop) => { stops.push(stop); },
  exit: () => undefined,
});

const RESOURCE = 'urn:koala:instance:inst-1';

function accessFromRoot() {
  let made = 0;
  let current = '';
  const asked: string[] = [];
  return {
    asked,
    rotate: () => { current = ''; },
    token: async (resource: string) => {
      asked.push(resource);
      if (!current) current = `access-${made += 1}`;
      return current;
    },
    freshToken: async (resource: string) => {
      asked.push(resource);
      current = `access-${made += 1}`;
      return current;
    },
    renewsAt: () => Date.now() + 60 * 60 * 1000,
  };
}

const koalaAt = (port: number) => ({ url: `http://127.0.0.1:${port}`, resource: RESOURCE });

async function awaitingSocket(key: string, onSocket?: (socket: Socket) => void) {
  let onConnected: (socket: Socket) => void = () => undefined;
  const connected = new Promise<Socket>((resolve) => { onConnected = resolve; });
  const server = await koalaAnsweringPayloads(world, {
    at: '/agent',
    key,
    connected: (socket) => {
      onConnected(socket);
      onSocket?.(socket);
    },
  });
  return { ...server, connected };
}

describe('the machine agent starting its work for its Koala', () => {
  it('connects to its Koala with a token root gave it for its Koala, reports its agents, its cluster and its GPUs, and starts its device worker, which polls the machine\'s queue', async () => {
    const heard: Record<string, unknown> = {};
    const { koala, port } = await koalaAnsweringPayloads(world, {
      at: '/agent',
      key: 'agent-work-payload-key-0123456789abcdef',
      connected: (socket) => {
        heard.token = (socket.handshake.auth as { token?: string }).token;
        socket.on('agents:settings', (_payload: unknown, ack: (answer: unknown) => void) => ack({ manual: [], signIns: {}, hiddenFolders: [] }));
        socket.on('agents:found', (found: unknown) => { heard.agents = found; });
        socket.on('machine:cluster', (state: unknown) => { heard.cluster = state; });
      },
    });
    const stops: Array<() => void> = [];
    const place = placeHere(stops);

    const access = accessFromRoot();
    const work = startWork(place, { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'work-desk', key: 'unused-here' }, koalaAt(port), access, () => undefined);
    expect(work.url).toBe(`http://127.0.0.1:${port}`);

    const pollers = async () => (await world.env.client.workflowService.describeTaskQueue({
      namespace: 'default', taskQueue: { name: deviceQueue('work-desk') }, taskQueueType: temporal.api.enums.v1.TaskQueueType.TASK_QUEUE_TYPE_ACTIVITY,
    })).pollers ?? [];
    await untilFound('work-desk connected and polling', async () => (
      (await pollers()).length > 0 && heard.agents !== undefined && heard.cluster !== undefined
        ? true
        : waiting('waiting for pollers, agents and cluster report')
    ));
    expect(access.asked.every((resource) => resource === RESOURCE)).toBe(true);
    const uid = process.getuid?.();
    const gid = process.getgid?.();
    expect(heard).toMatchObject({ token: 'access-1', agents: { agents: [{ id: 'goose', state: 'needs-adapter' }] }, cluster: { state: 'absent', gpus: [{ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 1, runtime: false }], problems: [], withoutDriver: [], ...(uid !== undefined && gid !== undefined ? { cacheOwner: { uid, gid } } : {}) } });
    expect(stops).toHaveLength(1);
    await new Promise<void>((done) => { void koala.close(() => done()); });
  });

  it('sends its Koala the fresh token root gives it before the first thing it sends once the one it holds changed, and connects again with a fresh one', async () => {
    const handshakes: string[] = [];
    const heard: string[] = [];
    const sockets: Socket[] = [];
    let manualAsked: () => void = () => undefined;
    const { koala, port } = await koalaAnsweringPayloads(world, {
      at: '/agent',
      key: 'agent-work-renewed-key-0123456789abcdef',
      connected: (socket) => {
        sockets.push(socket);
        handshakes.push((socket.handshake.auth as { token?: string }).token ?? '');
        socket.onAny((event: string, payload: { token?: string } | undefined) => { heard.push(event === MACHINE_CLIENT_TOKEN ? `token ${payload?.token ?? ''}` : event); });
        socket.on('agents:settings', (_payload: unknown, ack: (answer: unknown) => void) => {
          ack({ manual: [], signIns: {}, hiddenFolders: [] });
          manualAsked();
        });
      },
    });
    const asked = () => new Promise<void>((done) => { manualAsked = done; });
    const access = accessFromRoot();
    const firstAsk = asked();
    startWork(placeHere([]), { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'renewed-desk', key: 'unused-here' }, koalaAt(port), access, () => undefined);
    await firstAsk;
    expect(heard).not.toContain('token access-1');
    access.rotate();
    const secondAsk = asked();
    sockets[0]!.emit('agents:changed');
    await secondAsk;
    expect(heard.slice(heard.indexOf('token access-2'))[1]).toBe('agents:settings');
    const reconnected = asked();
    sockets[0]!.conn.close();
    await reconnected;
    expect(handshakes).toEqual(['access-1', 'access-3']);
    await new Promise<void>((done) => { void koala.close(() => done()); });
  });

  it('asks its Koala again once root is back, after its Koala refused it while root could not give it a token', async () => {
    const handshakes: string[] = [];
    let connected: () => void = () => undefined;
    const { koala, port } = await koalaAnsweringPayloads(world, { at: '/agent', key: 'agent-work-again-key-0123456789abcdef', connected: () => connected() });
    koala.of('/agent').use((socket, next) => {
      const token = (socket.handshake.auth as { token?: string }).token;
      handshakes.push(token ?? '');
      next(token ? undefined : new Error('Unauthorized: send a token root gave this machine for this Koala'));
    });
    let rootAnswers = false;
    const access = { ...accessFromRoot(), freshToken: async () => { if (!rootAnswers) throw new Error('unexpected HTTP response status code'); return 'fresh'; } };
    const work = startWork(placeHere([]), { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'again-desk', key: 'unused-here' }, koalaAt(port), access, () => undefined);
    const socket = made.sockets.at(-1)!;
    await new Promise<void>((refused) => socket.once('connect_error', () => refused()));
    expect(socket.active).toBe(false);
    rootAnswers = true;
    const back = new Promise<void>((done) => { connected = done; });
    work.again();
    await back;
    expect(handshakes).toEqual(['', 'fresh']);
    await new Promise<void>((done) => { void koala.close(() => done()); });
  });

  it('starts no command until its Koala has said which folders the person hid, and then neither a command nor a file tool reaches one, from the moment the person hides it', async () => {
    let hiddenFolders: string[] = [];
    let answer: () => void = () => undefined;
    const { koala, port, connected } = await awaitingSocket('agent-work-hides-key-0123456789abcdef', (socket) => {
      socket.on('agents:settings', (_payload: unknown, ack: (settings: unknown) => void) => { answer = () => ack({ manual: [], signIns: {}, hiddenFolders }); asked(); });
    });
    let asked: () => void = () => undefined;
    const untilAsked = () => new Promise<void>((done) => { asked = done; });
    const folder = path.join(world.rootDir, 'shop');
    await mkdir(path.join(folder, 'private'), { recursive: true });
    await writeFile(path.join(folder, 'private', 'plan'), 'PRIVATE\n');
    const first = untilAsked();
    startWork(placeHere([]), { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'hides-desk', key: 'unused-here' }, koalaAt(port), accessFromRoot(), () => undefined);
    const socket = await connected;
    const read = () => socket.emitWithAck('sandbox:exec', { leafId: 'leaf-1', command: 'cat private/plan', cwd: 'shop' }) as Promise<Record<string, unknown>>;
    await first;
    let ended = false;
    const early = read().then((ran) => { ended = true; return ran; });
    await socket.emitWithAck(MACHINE_MODELS_LIST, { extraCaches: [] });
    expect(ended).toBe(false);
    answer();
    expect(await early).toMatchObject({ stdout: 'PRIVATE\n', exitCode: 0 });

    hiddenFolders = [path.join(folder, 'private')];
    const again = untilAsked();
    socket.emit('agents:changed');
    await again;
    const after = read();
    answer();
    expect(await after).toMatchObject({ stdout: '', exitCode: 1 });
    const refused = { error: expect.stringContaining('which you hid on this machine under Machines') as string };
    expect(await socket.emitWithAck('sandbox:readFile', { leafId: 'leaf-1', path: 'shop/private/plan' })).toEqual(refused);
    expect(await socket.emitWithAck('sandbox:writeFile', { leafId: 'leaf-1', path: 'shop/private/plan', content: 'x' })).toEqual(refused);
    expect(await socket.emitWithAck('sandbox:listDir', { path: 'shop/private' })).toEqual(refused);
    expect(await socket.emitWithAck('sandbox:deleteFile', { path: 'shop/private/plan' })).toEqual(refused);
    expect(await readFile(path.join(folder, 'private', 'plan'), 'utf8')).toBe('PRIVATE\n');
    await new Promise<void>((done) => { void koala.close(() => done()); });
  });

  it('starts no command, and says why, when its Koala could not say which folders the person hid', async () => {
    const { koala, port, connected } = await awaitingSocket('agent-work-unsaid-key-0123456789abcdef', (socket) => {
      socket.on('agents:settings', (_payload: unknown, ack: (settings: unknown) => void) => ack({ error: 'the machines collection could not be read' }));
    });
    startWork(placeHere([]), { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'unsaid-desk', key: 'unused-here' }, koalaAt(port), accessFromRoot(), () => undefined);
    const socket = await connected;
    const ran = await socket.emitWithAck('sandbox:exec', { leafId: 'leaf-1', command: 'echo ran' }) as Record<string, unknown>;
    expect(ran).toMatchObject({ stdout: '', exitCode: -1 });
    expect(String(ran.stderr)).toContain('the machines collection could not be read');
    expect(await socket.emitWithAck('sandbox:readFile', { leafId: 'leaf-1', path: 'x' })).toEqual({ error: expect.stringContaining('which folders you hid on this machine is not known') as string });
    await new Promise<void>((done) => { void koala.close(() => done()); });
  });

  it('runs a command its Koala sends in the folder it names under the machine\'s own folder, and answers what the command printed and how it ended', async () => {
    const { koala, port, connected } = await awaitingSocket('agent-work-exec-key-0123456789abcdef', (socket) => {
      socket.on('agents:settings', (_payload: unknown, ack: (answer: unknown) => void) => ack({ manual: [], signIns: {}, hiddenFolders: [] }));
    });
    await mkdir(path.join(world.rootDir, 'project'), { recursive: true });
    startWork(placeHere([]), { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'exec-desk', key: 'unused-here' }, koalaAt(port), accessFromRoot(), () => undefined);
    const socket = await connected;
    const ran = await socket.emitWithAck('sandbox:exec', { leafId: 'leaf-1', command: 'pwd; echo a warning >&2; exit 3', cwd: 'project' }) as Record<string, unknown>;
    expect(ran).toMatchObject({ stdout: `${await realpath(path.join(world.rootDir, 'project'))}\n`, stderr: 'a warning\n', exitCode: 3, timedOut: false });
    const escaped = await socket.emitWithAck('sandbox:exec', { leafId: 'leaf-1', command: 'pwd', cwd: '../elsewhere' }) as Record<string, unknown>;
    expect(escaped.exitCode).not.toBe(0);
    expect(String(escaped.stderr)).toContain('escapes the root directory');
    await writeFile(path.join(world.rootDir, 'project', 'notes'), 'the project\n');
    await mkdir(path.join(world.rootDir, 'project', 'src'), { recursive: true });
    await writeFile(path.join(world.rootDir, 'another'), 'another project\n');
    const reaching = await socket.emitWithAck('sandbox:exec', { leafId: 'leaf-1', command: 'cat ../notes; cat ../../another', cwd: 'project/src', workspace: 'project' }) as Record<string, unknown>;
    expect(reaching).toMatchObject({ stdout: 'the project\n', exitCode: 1 });
    expect(String(reaching.stderr)).toContain('No such file or directory');
    await new Promise<void>((done) => { void koala.close(() => done()); });
  });

  it('installs Goose when its Koala asks, from the build Koala pins, and refuses a download that is not that build, leaving nothing half-installed', async () => {
    const scratch = await mkdtemp(path.join(os.tmpdir(), 'agent-work-goose-'));
    const home = process.env.HOME;
    process.env.HOME = path.join(scratch, 'home');
    const source = path.join(scratch, 'source');
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'goose'), '#!/bin/sh\necho goose\n');
    execFileSync('tar', ['-czf', path.join(scratch, 'goose.tar.gz'), '-C', source, './goose']);
    const build = await readFile(path.join(scratch, 'goose.tar.gz'));
    const downloads = createServer((req, res) => (req.url === '/goose.tar.gz' ? res.writeHead(200).end(build) : res.writeHead(404).end()));
    await new Promise<void>((listening) => downloads.listen(0, '127.0.0.1', () => listening()));
    const url = `http://127.0.0.1:${(downloads.address() as AddressInfo).port}/goose.tar.gz`;
    let sha256 = 'f'.repeat(64);
    const pins = (): AgentPins => ({ ...AGENT_PINS, goose: { ...AGENT_PINS.goose, builds: { 'linux-x64': { url, sha256, unpack: 'tar' } } } });

    const { koala, port, connected } = await awaitingSocket('agent-work-install-key-0123456789abcdef', (socket) => {
      socket.on('agents:settings', (_payload: unknown, ack: (answer: unknown) => void) => ack({ manual: [], signIns: {}, hiddenFolders: [] }));
    });
    try {
      startWork(placeHere([], pins), { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'install-desk', key: 'unused-here' }, koalaAt(port), accessFromRoot(), () => undefined);
      const socket = await connected;
      const agents = path.join(scratch, 'home', '.local', 'share', 'koala', 'agents');

      const refused = await socket.emitWithAck('agents:install', { id: 'goose' }) as { ok: boolean; output: string };
      expect(refused.ok).toBe(false);
      expect(refused.output).toBe(`the download of Goose ${AGENT_PINS.goose.version} from ${url} is not the pinned build (its sha256 is ${createHash('sha256').update(build).digest('hex')}, the pin is ${'f'.repeat(64)}), so nothing was installed`);
      expect(await readdir(agents)).toEqual([]);

      sha256 = createHash('sha256').update(build).digest('hex');
      const installed = await socket.emitWithAck('agents:install', { id: 'goose' }) as { ok: boolean; output: string };
      expect(installed).toEqual({ ok: true, output: `Installed Goose ${AGENT_PINS.goose.version} in ~/.local/share/koala/agents/goose` });
      await access(path.join(agents, 'goose', 'goose'), constants.X_OK);
      expect(await readdir(agents)).toEqual(['goose']);
    } finally {
      process.env.HOME = home;
      await new Promise<void>((done) => { void koala.close(() => done()); });
      await new Promise<void>((done) => downloads.close(() => done()));
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('lists and removes downloaded models in its cache root when its Koala asks over the socket', async () => {
    const cacheRoot = await mkdtemp(path.join(os.tmpdir(), 'agent-work-models-'));
    const modelDir = path.join(cacheRoot, 'vllm-model-cache', 'acme-tiny');
    await mkdir(modelDir, { recursive: true });
    await writeFile(path.join(modelDir, 'weights.safetensors'), Buffer.alloc(256));
    await writeFile(`${modelDir}.complete`, '');

    const { koala, port, connected } = await awaitingSocket('agent-work-models-key-0123456789abcdef');
    try {
      startWork(placeHere([], () => AGENT_PINS, cacheRoot), { rootUrl: 'http://127.0.0.1:1', rootDir: world.rootDir, deviceId: 'models-desk', key: 'unused-here' }, koalaAt(port), accessFromRoot(), () => undefined);
      const socket = await connected;

      const listed = await socket.emitWithAck(MACHINE_MODELS_LIST, { extraCaches: [] }) as Record<string, unknown>;
      expect(listed).toMatchObject({ ok: true, models: [{ cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 256, complete: true }] });

      const escaped = await socket.emitWithAck(MACHINE_MODELS_REMOVE, { cache: 'vllm-model-cache', folder: '../escape' }) as Record<string, unknown>;
      expect(escaped).toMatchObject({ ok: false });

      const removed = await socket.emitWithAck(MACHINE_MODELS_REMOVE, { cache: 'vllm-model-cache', folder: 'acme-tiny' }) as Record<string, unknown>;
      expect(removed).toEqual({ ok: true, removed: true });

      const after = await socket.emitWithAck(MACHINE_MODELS_LIST, { extraCaches: [] }) as Record<string, unknown>;
      expect(after).toEqual({ ok: true, models: [] });
    } finally {
      await new Promise<void>((done) => { void koala.close(() => done()); });
      await rm(cacheRoot, { recursive: true, force: true });
    }
  });
});
