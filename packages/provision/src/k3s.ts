import { serviceStep, type Provider, type ServiceContext } from './service.js';
import type { Step, StepState } from './steps.js';

export type Kubectl = (args: readonly string[]) => Promise<string>;

const readyBy = (field: string): string => `{.items[0].status.conditions[?(@.type=="Ready")].status} {.items[0].status.conditions[?(@.type=="Ready")].${field}}`;

const NODE_READY = readyBy('lastHeartbeatTime');
const DNS_READY = readyBy('lastTransitionTime');

export const readySince = (answer: string, since: number): boolean => {
  const [status, at] = answer.trim().split(' ');
  return status === 'True' && Boolean(at) && Date.parse(at!) >= since;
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
    if (!readySince(dns, started)) return { done: false, why: 'its DNS has not turned Ready since it started' };
    return { done: true };
  };
}

export function k3sStep<Context extends ServiceContext>(provider: Provider<Context>, kubectl: Kubectl, since: () => number): Step<Context> {
  return serviceStep({ id: 'k3s', title: 'k3s, its node and DNS ready,', provider, answers: k3sAnswers(kubectl, since) });
}
