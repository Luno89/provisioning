import fs from 'node:fs/promises';
import { failureOf, ignore } from '@koala/engine-core/failures';
import { partsWhy, podsWhy, previousLogs, ROLLOUT_KINDS, rolloutOf, withoutParts, withWhy, type CrashTries, type WorkloadHealth } from '@koala/provision';
import { deploymentsOfPods, loadProgressWords, STOPPED_SO, MODEL_SERVERS, namespaceOf, neverRecovers, phaseWords, radianceLoadProgress, serverCrash, serverPhase, SERVING_KINDS, servingOf, withoutStartingProbes, type ClusterAccess, type Reach, type ServerCrash } from '../infrastructure/index.js';
import type { Followed, LoadProgressShown, ModelStartup, StartupPhase } from '../platform/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { handedReach } from './handed-reach.js';
import type { StartupTold } from './startup-told.js';

export type ServerCrashes = Record<string, ServerCrash>;

export interface CheckWorkloadArgs {
  name: string;
  namespace?: string | undefined;
  clusterId: string;
  reach?: Reach | undefined;
  kubeconfig?: string | undefined;
  logFile?: string | undefined;
  told?: string | undefined;
  tries?: CrashTries | undefined;
  appType?: string | undefined;
  deploymentRecordId?: string | undefined;
  crashes?: ServerCrashes | undefined;
  radianceApiKey?: string | undefined;
}

export interface CheckWorkloadResult {
  health: WorkloadHealth;
  reason: string;
  tries?: CrashTries;
  crashes?: ServerCrashes;
  serverStopped?: true;
}

export interface CheckWorkloadSteps extends Pick<ClusterSteps, 'access'> {
  startups?: StartupTold | undefined;
}

interface ContainerLike { name?: string; restartCount?: number; state?: { running?: unknown }; lastState?: { terminated?: unknown } }
interface PodLike { kind?: string; metadata?: { name?: string; deletionTimestamp?: string }; status?: { phase?: string; containerStatuses?: ContainerLike[] } }

interface ServerStart {
  crashes: ServerCrashes;
  phase?: StartupPhase | undefined;
  load?: LoadProgressShown | undefined;
  loading?: string | undefined;
  runningPod?: string | undefined;
}

const RADIANCE_PORT = 8000;

async function readRadianceLoad(access: Pick<ClusterAccess, 'follow'>, reach: Reach, namespace: string, pod: string, apiKey: string | undefined): Promise<ModelStartup | undefined> {
  let resolvePort: (port: number | undefined) => void = () => undefined;
  const ready = new Promise<number | undefined>((resolve) => { resolvePort = resolve; });
  let printed = '';
  let resolved = false;
  const settle = (port: number | undefined) => {
    if (resolved) return;
    resolved = true;
    resolvePort(port);
  };
  let running: Followed | undefined;
  const ask = async (): Promise<ModelStartup | undefined> => {
    running = await access.follow(reach, ['port-forward', '--address', '127.0.0.1', '-n', namespace, `pod/${pod}`, `0:${RADIANCE_PORT}`], (chunk) => {
      printed += chunk;
      const match = printed.match(/Forwarding from 127\.0\.0\.1:(\d+)/);
      if (match) settle(parseInt(match[1] ?? '0', 10));
    });
    const end = () => settle(undefined);
    void running.ended.then(end, end);
    const port = await ready;
    if (!port) return undefined;
    const response = await fetch(`http://127.0.0.1:${port}/v1/models`, {
      headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
    });
    if (!response.ok) return undefined;
    return radianceLoadProgress(await response.json());
  };
  try {
    return await ask().catch(ignore('Radiance may not have opened its HTTP port yet while starting; the next watch check asks again'));
  } finally {
    running?.stop();
  }
}

async function serverStart(items: readonly unknown[], known: ServerCrashes, logOf: (pod: string, container: string, previous: boolean) => Promise<string>): Promise<ServerStart> {
  const crashes: ServerCrashes = { ...known };
  let phase: StartupPhase | undefined;
  let loading: string | undefined;
  let runningPod: string | undefined;
  const pods = (items as PodLike[]).filter((item) => item.kind === 'Pod' && !item.metadata?.deletionTimestamp && item.status?.phase !== 'Succeeded' && item.status?.phase !== 'Failed');
  for (const pod of pods) {
    const name = pod.metadata?.name ?? '';
    for (const container of pod.status?.containerStatuses ?? []) {
      const restarts = container.restartCount ?? 0;
      const key = `${name}/${container.name ?? ''}/${restarts}`;
      if (restarts > 0 && container.lastState?.terminated && !crashes[key]) {
        const crash = serverCrash(await logOf(name, container.name ?? '', true));
        if (crash) crashes[key] = crash;
      }
      if (container.state?.running) {
        if (name) runningPod = name;
        phase = serverPhase(await logOf(name, container.name ?? '', false)) ?? phase;
        if (phase) loading = name;
      }
    }
  }
  return { crashes, phase, loading, runningPod };
}

export async function CheckWorkloadActivity(args: CheckWorkloadArgs, steps: CheckWorkloadSteps): Promise<CheckWorkloadResult> {
  const reach = handedReach(args);
  const waiting = async (health: 'starting' | 'unknown', reason: string): Promise<CheckWorkloadResult> => {
    if (args.logFile && reason !== args.told) await fs.appendFile(args.logFile, `waiting: ${reason}`.split('\n').map((line) => `[deploy] ${line}\n`).join('')).catch(ignore('the log only shows progress, and the wait goes on without it'));
    return { health, reason };
  };
  let everything: unknown;
  try {
    everything = JSON.parse(await steps.access.kubectl(reach, ['get', `${ROLLOUT_KINDS},events`, '-n', namespaceOf(args), '-o', 'json']));
  } catch (err) {
    const failure = failureOf(err);
    if (failure.kind === 'final') return { health: 'unhealthy', reason: `the workload could not be read: ${failure.reason}` };
    return waiting('unknown', `the workload cannot be read yet: ${failure.reason}`);
  }
  const listed = withoutParts(everything);
  const tries: CrashTries = { ...args.tries };
  const rollout = rolloutOf(listed, tries);
  if (rollout.state !== 'done') {
    const listedItems = (listed as { items?: unknown[] } | null)?.items ?? [];
    let started: ServerStart | undefined;
    if (rollout.state === 'rolling' && MODEL_SERVERS.has(args.appType ?? '')) {
      try {
        started = await serverStart(listedItems, args.crashes ?? {}, (pod, container, previous) => steps.access.kubectl(reach, ['logs', pod, '-n', namespaceOf(args), '-c', container, ...(previous ? ['--previous'] : []), '--tail=400']));
      } catch (err) {
        const failure = failureOf(err);
        if (failure.kind === 'final') return { health: 'unhealthy', reason: `the model server's log could not be read: ${failure.reason}` };
        return { ...(await waiting('unknown', `the model server's log cannot be read yet: ${failure.reason}`)), tries, ...(args.crashes ? { crashes: args.crashes } : {}) };
      }
      const never = neverRecovers(started.crashes);
      if (never) {
        const servers = deploymentsOfPods(listedItems, Object.keys(started.crashes).map((key) => key.split('/')[0] ?? ''));
        if (servers.length === 0) return { health: 'unhealthy', reason: `${never}\nKoala found no deployment of it to stop, so it still holds its GPU until the app is removed` };
        try {
          for (const server of servers) await steps.access.kubectl(reach, ['scale', `deployment/${server}`, '--replicas=0', '-n', namespaceOf(args)]);
        } catch (err) {
          const failure = failureOf(err);
          if (failure.kind === 'final') return { health: 'unhealthy', reason: `${never}\nKoala could not stop it, so it still holds its GPU until the app is removed: ${failure.reason}` };
          return { ...(await waiting('unknown', `the model server will not start, and cannot be stopped just now: ${failure.reason}`)), tries, crashes: started.crashes };
        }
        return { health: 'unhealthy', reason: `${never}\n${STOPPED_SO}`, serverStopped: true };
      }
      if (args.appType === 'radiance' && started.runningPod) {
        const progress = await readRadianceLoad(steps.access, reach, namespaceOf(args), started.runningPod, args.radianceApiKey);
        if (progress) {
          started = { ...started, phase: progress.phase, ...(progress.load ? { load: progress.load } : {}), loading: started.runningPod };
        }
      }
      if (started.phase && args.deploymentRecordId) {
        if (!steps.startups) throw new Error(`the start of ${args.name}'s model server is shown on its record, and this check was given no way to tell it`);
        await steps.startups.tell(args.deploymentRecordId, { phase: started.phase, ...(started.load ? { load: started.load } : {}) }).catch(ignore('the server\'s start is only shown as it goes, and the check goes on without it'));
      }
    }
    const items = started?.loading ? withoutStartingProbes(listedItems, started.loading) : listedItems;
    const progressWords = started?.load ? loadProgressWords(started.load) : started?.phase ? phaseWords(started.phase) : undefined;
    const told = rollout.state === 'hopeless' ? rollout.reason : progressWords ? `${rollout.waiting}; the model server is ${progressWords}` : rollout.waiting;
    const why = withWhy(told, await podsWhy(items, told, previousLogs({ kubectl: (more) => steps.access.kubectl(reach, more) })));
    if (rollout.state === 'hopeless') return { health: 'unhealthy', reason: why };
    return { ...(await waiting('starting', why)), tries, ...(started ? { crashes: started.crashes } : {}) };
  }
  let services: unknown;
  try {
    services = JSON.parse(await steps.access.kubectl(reach, ['get', SERVING_KINDS, '-n', namespaceOf(args), '-o', 'json']));
  } catch (err) {
    const failure = failureOf(err);
    if (failure.kind === 'final') return { health: 'unhealthy', reason: `the app's services could not be read: ${failure.reason}` };
    return waiting('unknown', `the app's services cannot be read yet: ${failure.reason}`);
  }
  const serving = servingOf(withoutParts(services), listed);
  if (serving.state === 'serving') return { health: 'healthy', reason: partsWhy(everything) };
  if (serving.state === 'hopeless') return { health: 'unhealthy', reason: serving.reason };
  return { ...(await waiting('starting', serving.on)), tries };
}
