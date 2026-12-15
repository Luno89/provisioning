import { describe, expect, it } from 'vitest';
import { runSteps, wipeSteps, type Command, type Kubectl } from '@koala/provision';
import { fakeCommands, memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { k3sGone, k3sReady, k3sServiceStep, k3sThroughClusterSh, k3sWipe } from './k3s.js';

const NOW = new Date().toISOString();

const unixStamp = (ms: number): string => `@${Math.floor(ms / 1000)}`;

interface Cluster {
  node?: string;
  dns?: string;
  account?: string;
  addons?: string;
  deployments?: string;
  namespaces: string[];
  volumes?: { name: string; namespace: string; retained?: boolean; releasing?: number }[];
  terminating?: number;
  pods?: string[];
  asked: string[][];
}

const clusterOf = (given: Partial<Cluster> = {}): Cluster => ({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system'], asked: [], ...given });

const kubectlOn = (cluster: Cluster): Kubectl => async (args) => {
  cluster.asked.push([...args]);
  const said = args.join(' ');
  if (said.startsWith('get nodes')) return cluster.node ?? `True ${new Date().toISOString()}`;
  if (said.includes('k8s-app=kube-dns')) return cluster.dns ?? `True ${new Date().toISOString()}`;
  if (said.startsWith('get serviceaccount default')) return cluster.account ?? 'serviceaccount/default\n';
  if (said.startsWith('get addons')) return cluster.addons ?? 'ccm=a\ncoredns=b\nlocal-storage=c\nrolebindings=d\nruntimes=e\n';
  if (said.startsWith('get deployments')) return cluster.deployments ?? 'coredns=True\nlocal-path-provisioner=True\n';
  if (said.startsWith('get namespaces')) {
    if (cluster.terminating && cluster.terminating > 0) {
      cluster.terminating -= 1;
      return cluster.namespaces.join(' ');
    }
    cluster.namespaces = cluster.namespaces.filter((name) => !deleted(cluster).includes(name));
    return cluster.namespaces.join(' ');
  }
  if (said.startsWith('delete persistentvolume')) {
    cluster.volumes = (cluster.volumes ?? []).filter((volume) => !args.includes(volume.name));
    return '';
  }
  if (said.startsWith('get persistentvolumes')) {
    const left = (cluster.volumes ?? []).filter((volume) => {
      if (volume.retained || cluster.namespaces.includes(volume.namespace)) return true;
      if (!volume.releasing) return false;
      volume.releasing -= 1;
      return true;
    });
    return JSON.stringify({ items: left.map((volume) => ({ metadata: { name: volume.name }, spec: { claimRef: { namespace: volume.namespace }, persistentVolumeReclaimPolicy: volume.retained ? 'Retain' : 'Delete' } })) });
  }
  if (said.startsWith('get pods --all-namespaces')) return (cluster.pods ?? []).join(' ');
  if (said.startsWith('delete')) return '';
  throw new Error(`asked kubectl ${said}, which this cluster does not answer`);
};

const deleted = (cluster: Cluster): string[] => cluster.asked.filter((args) => args[0] === 'delete' && args[1] === 'namespace').flatMap((args) => args.slice(2).filter((arg) => !arg.startsWith('--')));

const noPause = { wait: { pause: async () => undefined } };

describe('k3s, ready to be used', () => {
  it('once its node and DNS are Ready, its default account is made, its own add-ons are applied and every kube-system deployment is available', async () => {
    expect(await k3sReady(kubectlOn(clusterOf()))()).toEqual({ done: true });
  });

  it('not yet while k3s has made no default account, saying so', async () => {
    expect(await k3sReady(kubectlOn(clusterOf({ account: '' })))()).toEqual({ done: false, why: 'it has made no default service account yet' });
  });

  it('not yet while one of its own add-ons is missing or not applied, naming them', async () => {
    expect(await k3sReady(kubectlOn(clusterOf({ addons: 'ccm=a\ncoredns=\nrolebindings=d\nruntimes=e\n' })))()).toEqual({ done: false, why: 'its own add-ons are not all applied yet: local-storage, coredns' });
  });

  it('not yet while a kube-system deployment is not available, naming it', async () => {
    expect(await k3sReady(kubectlOn(clusterOf({ deployments: 'coredns=True\nlocal-path-provisioner=False\nmetrics-server=\n' })))()).toEqual({ done: false, why: 'local-path-provisioner, metrics-server in kube-system not available yet' });
  });

  it('not yet while its API refuses kubectl as it starts, saying what it answered', async () => {
    const cluster = clusterOf();
    const answering = kubectlOn(cluster);
    const refusing: Kubectl = async (args) => {
      if (args[1] === 'addons') throw new Error('the server is currently unable to handle the request');
      return answering(args);
    };
    expect(await k3sReady(refusing)()).toEqual({ done: false, why: 'its API refuses kubectl while it starts: the server is currently unable to handle the request' });
  });

  it('not yet while its node is not Ready, saying so before anything of its add-ons', async () => {
    const cluster = clusterOf({ node: `False ${NOW}`, account: '' });
    expect(await k3sReady(kubectlOn(cluster))()).toEqual({ done: false, why: 'its node has not reported Ready since it started' });
  });
});

describe('root\'s k3s, run by cluster.sh as a unit of systemd', () => {
  const root = { script: '/opt/koala/scripts/cluster.sh', cluster: 'provisioning-lunorica' };

  const systemd = (states: string[], ran: string[] = []) => fakeCommands((command: Command) => {
    const args = command.args ?? [];
    if (command.command === 'systemctl' && args[0] === 'is-active') {
      const state = states[0] ?? 'active';
      if (states.length > 1) states.shift();
      return { code: state === 'active' ? 0 : 3, stdout: `${state}\n` };
    }
    if (command.command === 'systemctl' && args[0] === 'show' && args.includes('--property=InactiveExitTimestamp')) return { stdout: `${unixStamp(Date.now() - 60_000)}\n` };
    if (command.command === 'systemctl' && args[0] === 'show') return { stdout: `${states[0] === 'failed' ? 'failed' : 'activating'}\n` };
    if (command.command === 'bash') {
      ran.push(args.join(' '));
      return {};
    }
    return undefined;
  });

  it('is started by cluster.sh create when its unit is not active, then waited on until the description\'s check answers', async () => {
    const ran: string[] = [];
    const commands = systemd(['inactive', 'active'], ran);
    await runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf()))], { commands, ...noPause }, memoryReporter());
    expect(ran).toEqual(['/opt/koala/scripts/cluster.sh create provisioning-lunorica']);
  });

  const unitStartedAt = (at: () => number, failsAfter: number, ran: string[] = []) => {
    let looks = 0;
    let active = false;
    const commands = fakeCommands((command: Command) => {
      const args = command.args ?? [];
      if (command.command === 'systemctl' && args[0] === 'is-active') return active ? { stdout: 'active\n' } : { code: 3, stdout: 'inactive\n' };
      if (command.command === 'systemctl' && args.includes('--property=InactiveExitTimestamp')) return { stdout: `${unixStamp(at())}\n` };
      if (command.command === 'systemctl' && args[0] === 'show') {
        looks += 1;
        return { stdout: looks > failsAfter ? 'failed\n' : 'active\n' };
      }
      if (command.command === 'bash') {
        ran.push(args.join(' '));
        active = true;
        return {};
      }
      return undefined;
    });
    return { ...commands, active: () => { active = true; } };
  };

  it('is not taken as ready by a node whose kubelet last reported before its unit started, and fails once its unit has failed', async () => {
    const before = new Date(Date.now() - 60_000).toISOString();
    const started = Date.now();
    const failure = await stepFailureOf(runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf({ node: `True ${before}`, dns: `True ${before}` })))], { commands: unitStartedAt(() => started, 3), ...noPause }, memoryReporter()));
    expect(failure.why).toBe('k3s, its node, DNS and add-ons ready to answer: k3s-provisioning-lunorica.service failed: journalctl -u k3s-provisioning-lunorica.service says why (its node has not reported Ready since it started)');
  });

  it('is judged from when its unit itself started, so a step that finds it active but not answering yet ends once it answers, never waiting for a start that will not come', async () => {
    const unitStarted = Date.now() - 30_000;
    const reported = new Date(unitStarted + 10_000).toISOString();
    const cluster = clusterOf({ node: `True ${reported}`, dns: `True ${reported}`, deployments: 'coredns=True\nlocal-path-provisioner=False\n' });
    const ran: string[] = [];
    const commands = unitStartedAt(() => unitStarted, 3, ran);
    commands.active();
    const kubectl = kubectlOn(cluster);
    let looked = 0;
    const answering: Kubectl = async (args) => {
      if (args[0] === 'get' && args[1] === 'deployments' && (looked += 1) > 1) cluster.deployments = 'coredns=True\nlocal-path-provisioner=True\n';
      return kubectl(args);
    };
    await runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => answering)], { commands, ...noPause }, memoryReporter());
    expect(ran).toEqual(['/opt/koala/scripts/cluster.sh create provisioning-lunorica']);
  });

  it('after it was stopped to take new settings, waits until its node reports Ready since its unit started again', async () => {
    let unitStarted = Date.now() - 3_600_000;
    const cluster = clusterOf({ node: `True ${new Date(unitStarted + 1000).toISOString()}` });
    const ran: string[] = [];
    const inner = unitStartedAt(() => unitStarted, 6, ran);
    const commands = { run: async (command: Command, progress: Parameters<typeof inner.run>[1]) => {
      if (command.command === 'bash') unitStarted = Date.now();
      return inner.run(command, progress);
    } };
    const kubectl = kubectlOn(cluster);
    let nodeLooks = 0;
    const reporting: Kubectl = async (args) => {
      if (args[1] === 'nodes' && (nodeLooks += 1) === 3) cluster.node = `True ${new Date(unitStarted + 1000).toISOString()}`;
      return kubectl(args);
    };
    await runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => reporting)], { commands, ...noPause }, memoryReporter());
    expect(ran).toEqual(['/opt/koala/scripts/cluster.sh create provisioning-lunorica']);
    expect(nodeLooks).toBeGreaterThan(2);
  });

  it('is left alone when its unit is active and it answers', async () => {
    const ran: string[] = [];
    const reporter = memoryReporter();
    await runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf()))], { commands: systemd(['active'], ran), ...noPause }, reporter);
    expect(ran).toEqual([]);
    expect(reporter.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
  });

  it('fails, saying where to read why, once its unit has stopped after it was started, which nothing starts again', async () => {
    const commands = fakeCommands((command: Command) => {
      const args = command.args ?? [];
      if (command.command === 'systemctl' && args[0] === 'is-active') return { code: 3, stdout: 'inactive\n' };
      if (command.command === 'systemctl' && args.includes('--property=InactiveExitTimestamp')) return { stdout: `${unixStamp(Date.now())}\n` };
      if (command.command === 'systemctl' && args[0] === 'show') return { stdout: 'inactive\n' };
      if (command.command === 'bash') return {};
      return undefined;
    });
    const failure = await stepFailureOf(runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf()))], { commands, ...noPause }, memoryReporter()));
    expect(failure.why).toBe('k3s, its node, DNS and add-ons ready to answer: k3s-provisioning-lunorica.service is inactive since it was started: journalctl -u k3s-provisioning-lunorica.service says why');
  });

  it('fails, saying where to read why, once its unit has failed', async () => {
    const failure = await stepFailureOf(runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf()))], { commands: systemd(['failed']), ...noPause }, memoryReporter()));
    expect(failure.why).toBe('k3s, its node, DNS and add-ons ready to answer: k3s-provisioning-lunorica.service failed: journalctl -u k3s-provisioning-lunorica.service says why (k3s-provisioning-lunorica.service is failed)');
  });
});

describe('k3s, wiped', () => {
  const step = (cluster: Cluster) => k3sServiceStep(k3sThroughClusterSh({ script: 'cluster.sh', cluster: 'test' }), () => kubectlOn(cluster));
  const startedAMinuteAgo = Date.now() - 60_000;
  const commands = fakeCommands((command: Command) => (command.command === 'systemctl' && (command.args ?? []).includes('--property=InactiveExitTimestamp') ? { stdout: `${unixStamp(startedAMinuteAgo)}\n` } : { stdout: 'active\n' }));

  it('of the namespaces one stamp names alone, the pods running in them ended at once, waiting until they and the volumes they held are gone', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k0000aaaa-one', 'k1111bbbb-other'], volumes: [{ name: 'pvc-1', namespace: 'k0000aaaa-one' }], pods: ['k0000aaaa-one', 'k1111bbbb-other'], terminating: 2 });
    await wipeSteps([step(cluster)], { commands, ...noPause }, memoryReporter(), { mark: 'k0000aaaa' });
    expect(cluster.namespaces).toEqual(['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k1111bbbb-other']);
    expect(cluster.asked.filter((args) => args[0] === 'delete')).toEqual([
      ['delete', 'pods', '--all', '-n', 'k0000aaaa-one', '--grace-period=0', '--force', '--ignore-not-found', '--wait=false'],
      ['delete', 'namespace', 'k0000aaaa-one', '--ignore-not-found', '--wait=false'],
    ]);
  });

  it('of the volumes its namespaces held that their claims did not take with them, as a volume kept by a Retain policy is', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k0000aaaa-one'], volumes: [{ name: 'pvc-kept', namespace: 'k0000aaaa-one', retained: true }, { name: 'pvc-other', namespace: 'kube-system', retained: true }] });
    await wipeSteps([step(cluster)], { commands, ...noPause }, memoryReporter(), { mark: 'k0000aaaa' });
    expect(cluster.volumes?.map((volume) => volume.name)).toEqual(['pvc-other']);
    expect(cluster.asked.filter((args) => args[0] === 'delete' && args[1] === 'persistentvolume')).toEqual([['delete', 'persistentvolume', 'pvc-kept', '--ignore-not-found', '--wait=false']]);
  });

  it('leaves a volume its claim\'s Delete policy takes to the provisioner that releases it, waiting until it is gone', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k0000aaaa-one'], volumes: [{ name: 'pvc-released', namespace: 'k0000aaaa-one', releasing: 2 }] });
    await wipeSteps([step(cluster)], { commands, ...noPause }, memoryReporter(), { mark: 'k0000aaaa' });
    expect(cluster.asked.filter((args) => args[0] === 'delete' && args[1] === 'persistentvolume')).toEqual([]);
    expect(cluster.volumes?.[0]?.releasing).toBe(0);
  });

  it('of every namespace but k3s\'s own when no stamp is named', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k0000aaaa-one', 'koala'] });
    await wipeSteps([step(cluster)], { commands, ...noPause }, memoryReporter(), {});
    expect(cluster.namespaces).toEqual(['default', 'kube-node-lease', 'kube-public', 'kube-system']);
  });

  it('asks for the namespaces one stamp names, the pods in them and the volumes their claims keep to be removed, leaving the wait until they are gone to the steps\' wipe', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k0000aaaa-one'], volumes: [{ name: 'pvc-kept', namespace: 'k0000aaaa-one', retained: true }], pods: ['k0000aaaa-one'], terminating: 2 });
    const lines: string[] = [];
    await k3sWipe(() => kubectlOn(cluster))({ commands }, { line: (text) => lines.push(text) }, { mark: 'k0000aaaa' });
    expect(cluster.namespaces).toContain('k0000aaaa-one');
    expect(cluster.asked.filter((args) => args[0] === 'delete').map((args) => args.slice(0, 5).filter((arg) => !arg.startsWith('--')))).toEqual([
      ['delete', 'pods', '-n', 'k0000aaaa-one'],
      ['delete', 'namespace', 'k0000aaaa-one'],
      ['delete', 'persistentvolume', 'pvc-kept'],
    ]);
    expect(lines).toEqual(['asked k3s to remove the namespaces stamped k0000aaaa: k0000aaaa-one, and the volumes kept for them: pvc-kept']);
  });

  it('is gone only once no namespace and no volume claimed in one that a stamp names is left, naming what is', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k0000aaaa-one', 'k1111bbbb-other'], volumes: [{ name: 'pvc-released', namespace: 'k0000aaaa-gone', releasing: 1 }, { name: 'pvc-other', namespace: 'k1111bbbb-other', retained: true }] });
    const gone = k3sGone(() => kubectlOn(cluster));
    expect(await gone({ commands }, { mark: 'k0000aaaa' })).toEqual({ done: false, why: 'still there: k0000aaaa-one, persistentvolume/pvc-released' });
    cluster.namespaces = cluster.namespaces.filter((name) => name !== 'k0000aaaa-one');
    expect(await gone({ commands }, { mark: 'k0000aaaa' })).toEqual({ done: true });
  });

  it('refuses an empty stamp, removing nothing', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'koala'] });
    await expect(wipeSteps([step(cluster)], { commands, ...noPause }, memoryReporter(), { mark: '' })).rejects.toThrow('a wipe scoped by an empty stamp would remove every namespace; name the stamp, or no scope to wipe everything');
    expect(cluster.asked.filter((args) => args[0] === 'delete')).toEqual([]);
  });
});
