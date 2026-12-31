import type { Socket } from 'socket.io-client';
import { MACHINE_MODELS_LIST, MACHINE_MODELS_REMOVE, type ModelRemoveAnswer, type ModelsListAnswer } from '@koala/engine-core/downloaded-models';
import { startTelemetry } from '@koala/engine-core/telemetry-sdk';
import { connectAgainIfRefused, followedAccess, koalaSocket, type KoalaAccess } from './koala-access.js';
import type { Koala } from './root-link.js';
import {
  runCommand, readLocalFile, writeLocalFile, listLocalDir, deleteLocalFile, type ExecResult, type LocalPlace,
} from './sandbox-handlers.js';
import type { MachineConfig } from './machine-config.js';
import { PersonHides } from './person-hides.js';
import { KNOWN_AGENTS, agentSettingsOf, hidesOf, reportAgents, type AgentInstall, type AgentSettings, type DiscoveryDeps } from './agent-discovery.js';
import type { InstallOutcome } from './agent-install.js';
import { ExternalAgentSessions } from './external-agents.js';
import { LocalMcpServer } from './local-mcp.js';
import type { DeviceWorkerHost } from './device-worker-host.js';
import { followEngineWorker } from './device-worker-follow.js';
import { clusterOnConnect, type MachineHost } from './machine-cluster.js';
import { socketSink } from './telemetry-sink.js';
import { IdleGate, holding } from './idle-gate.js';
import { SelfUpdate, type serviceManagerOf, type UpdateReport } from './self-update.js';
import { discardBundle, placeOf, prepareBundle, swapBundle } from './agent-bundle.js';
import type { DeviceWorker, DeviceWorkerOptions } from './engine-worker.js';
import { machineCapacity } from './machine-capacity.js';
import { machineGpus } from './machine-gpus.js';
import { listCachedModels, machineCacheOwner, removeCachedModel } from './model-cache.js';
import { agentLog } from './agent-log.js';

export interface AgentPlace {
  agentDir: string;
  modelCacheRoot: string;
  ownBundle: string | undefined;
  service: ReturnType<typeof serviceManagerOf>;
  cluster: MachineHost;
  gate: IdleGate;
  discovery(rootDir: string): DiscoveryDeps;
  install(install: AgentInstall): Promise<InstallOutcome>;
  agentsNotSetUp(): Promise<string | undefined>;
  startDeviceWorker(options: DeviceWorkerOptions): Promise<DeviceWorker>;
  onStop(stop: () => void): void;
  exit(code: number): void;
}

const say = agentLog;


const settingsOver = (socket: Socket) => new Promise<AgentSettings>((resolve, reject) => {
  socket.emit('agents:settings', {}, (answer: unknown) => {
    try {
      resolve(agentSettingsOf(answer));
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
});

function watchAgents(place: AgentPlace, socket: Socket, config: MachineConfig, sessions: ExternalAgentSessions, gate: IdleGate, hides: PersonHides): void {
  const deps = place.discovery(config.rootDir);
  const rediscover = (): Promise<void> => discovered().catch((err: Error) => {
    sessions.notFound(err.message);
    say(`its agents were not reported this time, so Koala keeps the ones it last heard of: ${err.message}`);
  });
  const discovered = async (): Promise<void> => {
    const asked = hides.asking();
    const settings = await settingsOver(socket).catch((err: Error) => {
      asked.failed(err);
      throw err;
    });
    asked.told(hidesOf(settings));
    const found = await reportAgents(deps, settings, () => place.agentsNotSetUp(), (report, launches) => {
      sessions.setLaunches(launches, report.agents);
      socket.emit('agents:found', report);
    });
    sessions.setLaunches(found.launches, found.agents);
    const ready = found.agents.filter((agent) => agent.state === 'ready').map((agent) => agent.id);
    console.log(`[koala-local-agent] external agents: ${ready.length ? ready.join(', ') : 'none ready'}`);
  };
  socket.on('connect', () => { void rediscover(); });
  socket.on('agents:changed', () => { void rediscover(); });
  socket.on('agents:install', ({ id }: { id?: string }, ack: (answer: { ok: boolean; output: string }) => void) => {
    const known = KNOWN_AGENTS.find((agent) => agent.id === id);
    if (!known?.install) return ack({ ok: false, output: `there is nothing to install for ${String(id)}` });
    const install = known.install;
    void holding(gate, `installing ${known.id}'s adapter`, () => place.install(install)).then((outcome) => {
      ack(outcome);
      void rediscover();
    });
  });
}


export function startWork(
  place: AgentPlace,
  config: MachineConfig,
  koala: Koala,
  access: KoalaAccess,
  sessionsMade: (sessions: ExternalAgentSessions) => void,
): { url: string; again: () => void } {
  const { rootDir } = config;
  const koalaUrl = koala.url;
  const { gate } = place;
  const followed = followedAccess(access);
  const socket = koalaSocket({ url: koalaUrl, resource: koala.resource, access: followed, auth: { bundle: place.ownBundle ?? '' }, say });
  const bundlePlace = placeOf(place.agentDir);
  let worker: DeviceWorkerHost | undefined;
  const updates = new SelfUpdate({
    own: place.ownBundle,
    service: place.service,
    gate,
    prepare: (bundle) => prepareBundle({ place: bundlePlace, bundle, url: `${koalaUrl}/api/machines/agent.tgz`, node: process.execPath }),
    discard: () => discardBundle(bundlePlace),
    quiesce: () => worker?.pause() ?? Promise.resolve(),
    resume: () => worker?.resume() ?? Promise.resolve(),
    swap: () => swapBundle(bundlePlace),
    restart: () => place.exit(0),
    report: (report: UpdateReport) => { if (socket.connected) socket.emit('machine:update', report); },
    log: say,
  });
  socket.on('machine:bundle', (named: unknown) => { void updates.named(named); });
  startTelemetry({ service: 'koala-machine', ...(config.deviceId ? { machineId: config.deviceId } : {}), sink: socketSink(socket), log: (line) => console.warn(`[koala-local-agent] ${line}`) });
  const mcp = new LocalMcpServer({ log: say });
  void mcp.start();
  const tellRuns = (runIds: string[]) => { if (socket.connected) socket.emit('machine:runs', { runIds }); };
  const sessions = new ExternalAgentSessions({ rootDir, mcp, gate, onRunsChanged: tellRuns });
  sessionsMade(sessions);
  socket.on('connect', () => tellRuns(sessions.openRuns()));
  socket.on('connect', () => {
    const cacheOwner = machineCacheOwner();
    Promise.all([clusterOnConnect(place.cluster, say), machineGpus(place.cluster)]).then(
      ([state, gpus]) => { if (socket.connected) socket.emit('machine:cluster', { state, ...gpus, capacity: machineCapacity(), ...(cacheOwner ? { cacheOwner } : {}) }); },
      (err: Error) => say(`whether this machine has its cluster could not be read: ${err.message}`),
    );
  });
  socket.on('machine:run-ended', ({ runId }: { runId?: unknown } = {}) => {
    if (typeof runId !== 'string') return;
    void sessions.closeRun(runId).then((closed) => {
      if (closed) say(`${runId} ended, so its ${closed === 1 ? 'session is' : `${closed} sessions are`} closed`);
    });
  });
  place.onStop(() => { void sessions.closeAll().finally(() => place.exit(0)); });
  const hides = new PersonHides();
  const placeNow = async (): Promise<LocalPlace> => ({ rootDir, hides: await hides.now() });
  const onFile = <T>(use: (at: LocalPlace) => Promise<T>): Promise<T | { error: string }> => placeNow().then(use, (err: Error) => ({ error: err.message }));
  watchAgents(place, socket, config, sessions, gate, hides);
  worker = followEngineWorker(socket, config, { url: koalaUrl, resource: koala.resource, access: followed }, sessions, gate, place.cluster, hides, place.startDeviceWorker);

  socket.on('connect', () => say(`connected to its Koala at ${koalaUrl} — root: ${rootDir}`));
  socket.on('disconnect', (reason) => say(`disconnected from its Koala: ${reason}`));
  socket.on('connect_error', (err: Error) => {
    console.error(`[koala-local-agent] its Koala refused or could not be reached: ${err.message}`);
  });

  socket.on('sandbox:exec', (
    { command, cwd, workspace, maxOutputChars, timeoutMs }: { leafId: string; command: string; cwd?: string; workspace?: string; maxOutputChars?: number; timeoutMs?: number },
    ack: (result: ExecResult) => void,
  ) => {
    void holding(gate, 'a command', async () => {
      const options: { timeoutMs?: number | undefined; subPath?: string | undefined; workspace?: string | undefined; maxOutputChars?: number | undefined } = {
        ...(timeoutMs ? { timeoutMs } : {}),
        ...(workspace !== undefined ? { workspace } : {}),
      };
      if (cwd !== undefined) options.subPath = cwd;
      if (maxOutputChars !== undefined) options.maxOutputChars = maxOutputChars;
      return runCommand(await placeNow(), command, options);
    }).then(ack, (err: Error) => ack({ stdout: '', stderr: `the command could not start: ${err.message}`, exitCode: -1, timedOut: false }));
  });

  socket.on('sandbox:readFile', (
    { path: relativePath }: { leafId: string; path: string },
    ack: (result: { content: string } | { error: string }) => void,
  ) => {
    void onFile((at) => readLocalFile(at, relativePath)).then(ack);
  });

  socket.on('sandbox:writeFile', (
    { path: relativePath, content, encoding }: { leafId: string; path: string; content: string; encoding?: 'base64' },
    ack: (result?: { error: string }) => void,
  ) => {
    const bytes = Buffer.from(content, encoding === 'base64' ? 'base64' : 'utf8');
    void onFile((at) => writeLocalFile(at, relativePath, bytes)).then(ack);
  });

  socket.on('sandbox:listDir', (
    { path: relativePath }: { path: string },
    ack: (result: { entries: { name: string; path: string; type: 'file' | 'dir' }[] } | { error: string }) => void,
  ) => {
    void onFile((at) => listLocalDir(at, relativePath)).then(ack);
  });

  socket.on('sandbox:deleteFile', (
    { path: relativePath }: { path: string },
    ack: (result?: { error: string }) => void,
  ) => {
    void onFile((at) => deleteLocalFile(at, relativePath)).then(ack);
  });

  socket.on(MACHINE_MODELS_LIST, (
    payload: { extraCaches?: unknown } | undefined,
    ack: (answer: ModelsListAnswer) => void,
  ) => {
    const extra = Array.isArray(payload?.extraCaches) ? payload.extraCaches.filter((entry): entry is string => typeof entry === 'string') : [];
    void listCachedModels(place.modelCacheRoot, extra).then(ack);
  });

  socket.on(MACHINE_MODELS_REMOVE, (
    payload: { cache?: unknown; folder?: unknown } | undefined,
    ack: (answer: ModelRemoveAnswer) => void,
  ) => {
    void holding(gate, 'removing a downloaded model', () => removeCachedModel(place.modelCacheRoot, payload?.cache, payload?.folder))
      .then(ack);
  });

  return { url: koalaUrl, again: () => { if (connectAgainIfRefused(socket)) say(`asking its Koala at ${koalaUrl} again, now that root is back`); } };
}

