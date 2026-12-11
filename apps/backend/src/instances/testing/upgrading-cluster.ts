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

export const checkInJob = (name: string, created: string, active: boolean, annotations?: Record<string, string>) => ({ metadata: { name, creationTimestamp: created, ownerReferences: [{ kind: 'CronJob', name: 'luno-self-upgrade' }], ...(annotations ? { annotations } : {}) }, status: active ? { active: 1 } : annotations ? { failed: 1 } : { succeeded: 1 } });

export interface MachineMemory { allocatable: string; pods: unknown[]; usage: unknown[]; manifest: unknown[] }

const surging = (name: string, memory: string) => ({ kind: 'Deployment', metadata: { name }, spec: { strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } }, template: { spec: { containers: [{ name, resources: { requests: { memory } } }] } } } });
export const NEW_RELEASE = [surging('luno-backend', '1Gi'), surging('luno-worker-engine', '1Gi')];
export const runningPod = (name: string, memory: string) => ({ metadata: { namespace: 'nowrinkles', name }, spec: { containers: [{ name, resources: { requests: { memory } } }] }, status: { phase: 'Running' } });
export const ROOMY: MachineMemory = { allocatable: '10Gi', pods: [runningPod('luno-backend-old', '1Gi')], usage: [], manifest: NEW_RELEASE };

export function upgradingCluster(rollouts: Snapshot[][], refusing: string[] = [], logs = '', jobs: unknown[] = [checkInJob('luno-self-upgrade-a', '2026-12-06T14:00:00Z', true)], machine: MachineMemory | 'unmeasured' = ROOMY, cronJob: Record<string, string> = {}): { cluster: ChartCluster; ran: string[] } {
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
    if (command === 'helm' && args[0] === 'upgrade' && args.includes('--dry-run=server')) {
      if (machine === 'unmeasured') return JSON.stringify({ manifest: '' });
      return JSON.stringify({ manifest: machine.manifest.map((doc) => JSON.stringify(doc)).join('\n---\n') });
    }
    if (command === 'kubectl' && args[0] === 'get' && args[1] === '--raw') {
      if (machine === 'unmeasured') throw new Error('kubectl get ended with 1: Error from server (ServiceUnavailable): the server is currently unable to handle the request (get pods.metrics.k8s.io)');
      if (args[2] === '/api/v1/nodes') return JSON.stringify({ items: [{ status: { allocatable: { memory: machine.allocatable } } }] });
      if (args[2] === '/api/v1/pods') return JSON.stringify({ items: machine.pods });
      if (args[2] === '/apis/metrics.k8s.io/v1beta1/pods') return JSON.stringify({ items: machine.usage });
    }
    if (command === 'helm' && args[0] === 'upgrade') {
      inputs = args.find((arg) => arg.startsWith(`${INPUTS_VALUE}=`))!.slice(INPUTS_VALUE.length + 1);
      return '';
    }
    if (command === 'helm' && args[0] === 'rollback') return '';
    if (command === 'kubectl' && args[0] === 'logs') return logs;
    if (command === 'kubectl' && args[0] === 'annotate') return '';
    if (command === 'kubectl' && args[0] === 'get' && args[1] === 'jobs') return JSON.stringify({ items: jobs });
    if (command === 'kubectl' && args[0] === 'get' && args[1] === 'cronjob') return JSON.stringify({ metadata: { name: args[2], annotations: cronJob } });
    if (command === 'kubectl' && args[0] === 'get' && args[1] === 'pod') return JSON.stringify({ metadata: { name: args[2], labels: { 'batch.kubernetes.io/job-name': String(args[2]).replace(/-[a-z0-9]+$/, '') } } });
    if (command === 'kubectl' && args[0] === 'get') return rollout.kubectl(args);
    throw new Error(`the cluster was asked ${line}, which the test does not answer`);
  };
  return { cluster: { kubectl: (args: readonly string[]) => run('kubectl', args), helm: (args: readonly string[]) => run('helm', args), watch: rollout.watch }, ran };
}

export const setupJob = (status: Record<string, unknown>) => ({ kind: 'Job', metadata: { name: 'luno-seed-4', labels: { [SETUP_LABEL]: 'seed' } }, status });
export const withJob = (listed: { items: unknown[] }, job: unknown, ...more: unknown[]) => ({ items: [...listed.items, job, ...more] });
export const helmRan = (ran: string[]) => ran.filter((line) => /^helm (upgrade|rollback)/.test(line) && !line.includes('--dry-run')).map((line) => line.split(' ').slice(0, 2).join(' '));
