import { describe, expect, it } from 'vitest';
import { memoryReporter } from '../testing/memory-reporter.js';
import { expectReadyOnlySinceStart } from '../testing/ready-since.js';
import { k3sAnswers, k3sStep, readySince } from './k3s.js';
import type { Provider } from './service.js';
import { runSteps, StepFailed } from './steps.js';

const START = Date.parse('2026-11-05T10:00:00Z');
const at = (ms: number) => new Date(ms).toISOString();

const answering = (answers: string[]) => async (args: readonly string[]) => {
  const next = answers.shift();
  if (next === undefined) throw new Error(`asked ${args.join(' ')} once too often`);
  if (next === 'refused') throw new Error('The connection to the server 127.0.0.1:6443 was refused');
  return next;
};

describe('k3s, ready', () => {
  it('once its node and its DNS turned Ready since it started', async () => {
    expect(await k3sAnswers(answering([`True ${at(START + 1)}`, `True ${at(START + 2)}`]), () => START)()).toEqual({ done: true });
  });

  it('not yet while either turned Ready only before this start, saying which', async () => {
    expect(await k3sAnswers(answering([`True ${at(START - 1)}`, `True ${at(START + 2)}`]), () => START)()).toEqual({ done: false, why: 'its node has not reported Ready since it started' });
    expect(await k3sAnswers(answering([`True ${at(START + 1)}`, `False ${at(START + 2)}`]), () => START)()).toEqual({ done: false, why: 'its DNS has not turned Ready since it started' });
  });

  it('judges its node by the status its kubelet last posted, which a restarted kubelet posts again, never by when Ready last changed, which stays put when Ready stays True across a restart', async () => {
    const node = (heartbeat: number, transition: number) => async (args: readonly string[]) => {
      const asked = args.join(' ');
      if (asked.includes('k8s-app=kube-dns')) return asked.includes('lastTransitionTime') ? `True ${at(START + 2)}` : 'True';
      if (asked.includes('lastHeartbeatTime')) return `True ${at(heartbeat)}`;
      return `True ${at(transition)}`;
    };
    expect(await k3sAnswers(node(START + 1, START - 3_600_000), () => START)()).toEqual({ done: true });
    expect(await k3sAnswers(node(START - 1, START + 1), () => START)()).toEqual({ done: false, why: 'its node has not reported Ready since it started' });
  });

  it('judges a DNS that kept running across a restart, Ready from before it, by its own readiness probe asked through the restarted API', async () => {
    const asked: string[] = [];
    const cluster = (dns: string, probe: () => string) => async (args: readonly string[]) => {
      const said = args.join(' ');
      asked.push(said);
      if (said.startsWith('get --raw')) return probe();
      if (said.includes('k8s-app=kube-dns')) return dns;
      return `True ${at(START + 1)}`;
    };
    const keptRunning = `True ${at(START - 60_000)} ${at(START - 120_000)} coredns-7f9 8181 /ready`;
    expect(await k3sAnswers(cluster(keptRunning, () => 'OK'), () => START)()).toEqual({ done: true });
    expect(asked).toContain('get --raw /api/v1/namespaces/kube-system/pods/coredns-7f9:8181/proxy/ready');
    expect(await k3sAnswers(cluster(keptRunning, () => { throw new Error('error trying to reach service: dial tcp 10.42.0.2:8181: connect: connection refused'); }), () => START)()).toEqual({ done: false, why: 'its DNS kept running across the restart, and its readiness probe does not answer yet: error trying to reach service: dial tcp 10.42.0.2:8181: connect: connection refused' });
    const startedSince = `True ${at(START - 60_000)} ${at(START + 5)} coredns-7f9 8181 /ready`;
    expect(await k3sAnswers(cluster(startedSince, () => 'OK'), () => START)()).toEqual({ done: false, why: 'its DNS has not turned Ready since it started' });
  });

  it('takes when it started from the place that knows, asked as it looks', async () => {
    expect(await k3sAnswers(answering([`True ${at(START + 1)}`, `True ${at(START + 2)}`]), async () => START)()).toEqual({ done: true });
  });

  it('not yet while its API refuses kubectl, which is what starting looks like', async () => {
    expect(await k3sAnswers(answering(['refused']), () => START)()).toEqual({ done: false, why: 'its API refuses kubectl while it starts: The connection to the server 127.0.0.1:6443 was refused' });
  });

  it('judges readiness only from a transition since the start', () => {
    expectReadyOnlySinceStart(readySince);
  });

  it('is waited on until its provider says it ended for good, and then fails with why', async () => {
    let started = false;
    const provider: Provider<object> = {
      running: async () => (started ? { done: true } : { done: false, why: 'k3s is stopped' }),
      start: async () => { started = true; },
      ended: async () => 'k3s stopped while it started: no space left',
    };
    const failure: unknown = await runSteps([k3sStep(provider, answering(['refused', 'refused']), () => START)], { wait: { pause: async () => undefined } }, memoryReporter()).then(() => undefined, (err: unknown) => err);
    expect(failure).toBeInstanceOf(StepFailed);
    expect((failure as StepFailed).why).toMatch(/^k3s, its node and DNS ready, to answer: k3s stopped while it started: no space left/);
  });
});
