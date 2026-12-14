import fs from 'node:fs/promises';
import { failureOf, ignore } from '@koala/engine-core/failures';
import { podsWhy, previousLogs, ROLLOUT_KINDS, rolloutOf, withWhy, type CrashTries, type WorkloadHealth } from '@koala/provision';
import { namespaceOf, SERVING_KINDS, servingOf, type Reach } from '../infrastructure/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { handedReach } from './handed-reach.js';

export interface CheckWorkloadArgs {
  name: string;
  namespace?: string | undefined;
  clusterId: string;
  reach?: Reach | undefined;
  kubeconfig?: string | undefined;
  logFile?: string | undefined;
  told?: string | undefined;
  tries?: CrashTries | undefined;
}

export interface CheckWorkloadResult {
  health: WorkloadHealth;
  reason: string;
  tries?: CrashTries;
}

export async function CheckWorkloadActivity(args: CheckWorkloadArgs, steps: Pick<ClusterSteps, 'access'>): Promise<CheckWorkloadResult> {
  const reach = handedReach(args);
  const waiting = async (health: 'starting' | 'unknown', reason: string): Promise<CheckWorkloadResult> => {
    if (args.logFile && reason !== args.told) await fs.appendFile(args.logFile, `waiting: ${reason}`.split('\n').map((line) => `[deploy] ${line}\n`).join('')).catch(ignore('the log only shows progress, and the wait goes on without it'));
    return { health, reason };
  };
  let listed: unknown;
  try {
    listed = JSON.parse(await steps.access.kubectl(reach, ['get', `${ROLLOUT_KINDS},events`, '-n', namespaceOf(args), '-o', 'json']));
  } catch (err) {
    const failure = failureOf(err);
    if (failure.kind === 'final') return { health: 'unhealthy', reason: `the workload could not be read: ${failure.reason}` };
    return waiting('unknown', `the workload cannot be read yet: ${failure.reason}`);
  }
  const tries: CrashTries = { ...args.tries };
  const rollout = rolloutOf(listed, tries);
  if (rollout.state !== 'done') {
    const told = rollout.state === 'hopeless' ? rollout.reason : rollout.waiting;
    const items = (listed as { items?: unknown[] } | null)?.items ?? [];
    const why = withWhy(told, await podsWhy(items, told, previousLogs({ kubectl: (more) => steps.access.kubectl(reach, more) })));
    if (rollout.state === 'hopeless') return { health: 'unhealthy', reason: why };
    return { ...(await waiting('starting', why)), tries };
  }
  let services: unknown;
  try {
    services = JSON.parse(await steps.access.kubectl(reach, ['get', SERVING_KINDS, '-n', namespaceOf(args), '-o', 'json']));
  } catch (err) {
    const failure = failureOf(err);
    if (failure.kind === 'final') return { health: 'unhealthy', reason: `the app's services could not be read: ${failure.reason}` };
    return waiting('unknown', `the app's services cannot be read yet: ${failure.reason}`);
  }
  const serving = servingOf(services, listed);
  if (serving.state === 'serving') return { health: 'healthy', reason: '' };
  if (serving.state === 'hopeless') return { health: 'unhealthy', reason: serving.reason };
  return { ...(await waiting('starting', serving.on)), tries };
}
