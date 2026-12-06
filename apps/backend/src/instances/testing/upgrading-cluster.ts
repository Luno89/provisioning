import { INPUTS_VALUE, SETUP_LABEL, type ChartCluster } from '@koala/provision';
import { scriptedRollout, type Snapshot } from '@koala/provision/testing';

export const rolledOut = (revision: string, container: Record<string, unknown>, done: boolean) => ({ items: [
  { kind: 'Deployment', metadata: { name: 'luno-backend', generation: 2, annotations: { 'deployment.kubernetes.io/revision': revision } }, spec: { replicas: 1 }, status: { observedGeneration: 2, replicas: 1, updatedReplicas: done ? 1 : 0, availableReplicas: done ? 1 : 0 } },
  { kind: 'ReplicaSet', metadata: { name: `rs-${revision}`, annotations: { 'deployment.kubernetes.io/revision': revision }, ownerReferences: [{ kind: 'Deployment', name: 'luno-backend' }] } },
  { kind: 'Pod', metadata: { name: `pod-${revision}`, ownerReferences: [{ kind: 'ReplicaSet', name: `rs-${revision}` }] }, status: { phase: 'Running', containerStatuses: [{ name: 'backend', ...container }] } },
] });
export const READY = { ready: true, state: { running: {} } };
export const STARTING = { ready: false, state: { waiting: { reason: 'ContainerCreating' } } };
export const PULLING = { ready: false, state: { waiting: { reason: 'ImagePullBackOff' } } };

export const checkInJob = (name: string, created: string, active: boolean) => ({ metadata: { name, creationTimestamp: created, ownerReferences: [{ kind: 'CronJob', name: 'luno-self-upgrade' }] }, status: active ? { active: 1 } : { succeeded: 1 } });

export function upgradingCluster(rollouts: Snapshot[][], refusing: string[] = [], logs = '', jobs: unknown[] = [checkInJob('luno-self-upgrade-a', '2026-12-06T14:00:00Z', true)]): { cluster: ChartCluster; ran: string[] } {
  const ran: string[] = [];
  const rollout = scriptedRollout(rollouts.length > 0 ? rollouts : [[{ items: [] }]]);
  let inputs = 'what old111 was installed from';
  const run = async (command: string, args: readonly string[]) => {
    const line = `${command} ${args.join(' ')}`;
    ran.push(line);
    if (refusing.some((prefix) => line.startsWith(prefix))) throw new Error(`${command} ${args[0]} ended with 1: refused`);
    if (command === 'helm' && args[0] === 'list') return JSON.stringify([{ name: 'luno', revision: '3', status: 'deployed' }]);
    if (command === 'helm' && args[0] === 'history') return JSON.stringify([{ revision: 3, status: 'deployed', description: 'Upgrade complete' }]);
    if (command === 'helm' && args[0] === 'get') return JSON.stringify({ [INPUTS_VALUE]: inputs });
    if (command === 'helm' && args[0] === 'upgrade') {
      inputs = args.find((arg) => arg.startsWith(`${INPUTS_VALUE}=`))!.slice(INPUTS_VALUE.length + 1);
      return '';
    }
    if (command === 'helm' && args[0] === 'rollback') return '';
    if (command === 'kubectl' && args[0] === 'logs') return logs;
    if (command === 'kubectl' && args[0] === 'get' && args[1] === 'jobs') return JSON.stringify({ items: jobs });
    if (command === 'kubectl' && args[0] === 'get') return rollout.kubectl(args);
    throw new Error(`the cluster was asked ${line}, which the test does not answer`);
  };
  return { cluster: { kubectl: (args: readonly string[]) => run('kubectl', args), helm: (args: readonly string[]) => run('helm', args), watch: rollout.watch }, ran };
}

export const setupJob = (status: Record<string, unknown>) => ({ kind: 'Job', metadata: { name: 'luno-seed-4', labels: { [SETUP_LABEL]: 'seed' } }, status });
export const withJob = (listed: { items: unknown[] }, job: unknown, ...more: unknown[]) => ({ items: [...listed.items, job, ...more] });
export const helmRan = (ran: string[]) => ran.filter((line) => /^helm (upgrade|rollback)/.test(line)).map((line) => line.split(' ').slice(0, 2).join(' '));
