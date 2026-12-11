import { serviceStep, type Provider, type ServiceContext } from './service.js';
import type { Step, StepState } from './steps.js';

export type Kubectl = (args: readonly string[]) => Promise<string>;

const readyBy = (field: string): string => `{.items[0].status.conditions[?(@.type=="Ready")].status} {.items[0].status.conditions[?(@.type=="Ready")].${field}}`;

const NODE_READY = readyBy('lastHeartbeatTime');
const DNS_READY = `${readyBy('lastTransitionTime')} {.items[0].status.containerStatuses[0].state.running.startedAt} {.items[0].metadata.name} {.items[0].spec.containers[0].readinessProbe.httpGet.port} {.items[0].spec.containers[0].readinessProbe.httpGet.path}`;

export const readySince = (answer: string, since: number): boolean => {
  const [status, at] = answer.trim().split(' ');
  return status === 'True' && Boolean(at) && Date.parse(at!) >= since;
};

const keptRunning = (answer: string, since: number): { pod: string; port: string; path: string } | undefined => {
  const [status, , running, pod, port, path] = answer.trim().split(' ');
  if (status !== 'True' || !running || !pod || !port || !path) return undefined;
  return Date.parse(running) < since ? { pod, port, path } : undefined;
};

export function k3sAnswers(kubectl: Kubectl, since: () => number | Promise<number>): () => Promise<StepState> {
  return async () => {
    let node: string;
    let dns: string;
    try {
      node = await kubectl(['get', 'nodes', '-o', `jsonpath=${NODE_READY}`]);
      dns = await kubectl(['-n', 'kube-system', 'get', 'pod', '-l', 'k8s-app=kube-dns', '-o', `jsonpath=${DNS_READY}`]);
    } catch (err) {
      return { done: false, why: `its API refuses kubectl while it starts: ${err instanceof Error ? err.message : String(err)}` };
    }
    const started = await since();
    if (!readySince(node, started)) return { done: false, why: 'its node has not reported Ready since it started' };
    if (readySince(dns, started)) return { done: true };
    const kept = keptRunning(dns, started);
    if (!kept) return { done: false, why: 'its DNS has not turned Ready since it started' };
    try {
      await kubectl(['get', '--raw', `/api/v1/namespaces/kube-system/pods/${kept.pod}:${kept.port}/proxy${kept.path}`]);
      return { done: true };
    } catch (err) {
      return { done: false, why: `its DNS kept running across the restart, and its readiness probe does not answer yet: ${err instanceof Error ? err.message : String(err)}` };
    }
  };
}

export function k3sStep<Context extends ServiceContext>(provider: Provider<Context>, kubectl: Kubectl, since: () => number): Step<Context> {
  return serviceStep({ id: 'k3s', title: 'k3s, its node and DNS ready,', provider, answers: k3sAnswers(kubectl, since) });
}
