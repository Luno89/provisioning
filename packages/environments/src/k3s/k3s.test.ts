import { describe, expect, it } from 'vitest';
import { runSteps, wipeSteps, type Command, type Kubectl } from '@koala/provision';
import { fakeCommands, memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { k3sReady, k3sServiceStep, k3sThroughClusterSh } from './k3s.js';

const NOW = new Date().toISOString();

interface Cluster {
  node?: string;
  dns?: string;
  account?: string;
  addons?: string;
  deployments?: string;
  namespaces: string[];
  volumes?: { name: string; namespace: string; retained?: boolean }[];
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
  if (said.startsWith('get persistentvolumes')) return JSON.stringify({ items: (cluster.volumes ?? []).filter((volume) => volume.retained || cluster.namespaces.includes(volume.namespace)).map((volume) => ({ metadata: { name: volume.name }, spec: { claimRef: { namespace: volume.namespace } } })) });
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

  it('not yet while its node is not Ready, saying so before anything of its add-ons', async () => {
    const cluster = clusterOf({ node: `False ${NOW}`, account: '' });
    expect(await k3sReady(kubectlOn(cluster))()).toEqual({ done: false, why: 'its node has not turned Ready since it started' });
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

  it('is not taken as ready by a node that turned Ready before this start, and fails once its unit has failed', async () => {
    const before = new Date(Date.now() - 60_000).toISOString();
    let looks = 0;
    const commands = fakeCommands((command: Command) => {
      const args = command.args ?? [];
      if (command.command === 'systemctl' && args[0] === 'is-active') return looks === 0 ? { code: 3, stdout: 'inactive\n' } : { stdout: 'active\n' };
      if (command.command === 'systemctl' && args[0] === 'show') {
        looks += 1;
        return { stdout: looks > 3 ? 'failed\n' : 'active\n' };
      }
      if (command.command === 'bash') return {};
      return undefined;
    });
    const failure = await stepFailureOf(runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf({ node: `True ${before}`, dns: `True ${before}` })))], { commands, ...noPause }, memoryReporter()));
    expect(failure.why).toBe('k3s, its node, DNS and add-ons ready to answer: k3s-provisioning-lunorica.service failed: journalctl -u k3s-provisioning-lunorica.service says why (its node has not turned Ready since it started)');
  });

  it('is left alone when its unit is active and it answers', async () => {
    const ran: string[] = [];
    const reporter = memoryReporter();
    await runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf()))], { commands: systemd(['active'], ran), ...noPause }, reporter);
    expect(ran).toEqual([]);
    expect(reporter.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
  });

  it('fails, saying where to read why, once its unit has failed', async () => {
    const failure = await stepFailureOf(runSteps([k3sServiceStep(k3sThroughClusterSh(root), () => kubectlOn(clusterOf()))], { commands: systemd(['failed']), ...noPause }, memoryReporter()));
    expect(failure.why).toBe('k3s, its node, DNS and add-ons ready to answer: k3s-provisioning-lunorica.service failed: journalctl -u k3s-provisioning-lunorica.service says why (k3s-provisioning-lunorica.service is failed)');
  });
});

describe('k3s, wiped', () => {
  const step = (cluster: Cluster) => k3sServiceStep(k3sThroughClusterSh({ script: 'cluster.sh', cluster: 'test' }), () => kubectlOn(cluster));
  const commands = fakeCommands(() => ({ stdout: 'active\n' }));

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

  it('of every namespace but k3s\'s own when no stamp is named', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'k0000aaaa-one', 'koala'] });
    await wipeSteps([step(cluster)], { commands, ...noPause }, memoryReporter(), {});
    expect(cluster.namespaces).toEqual(['default', 'kube-node-lease', 'kube-public', 'kube-system']);
  });

  it('refuses an empty stamp, removing nothing', async () => {
    const cluster = clusterOf({ namespaces: ['default', 'kube-node-lease', 'kube-public', 'kube-system', 'koala'] });
    await expect(wipeSteps([step(cluster)], { commands, ...noPause }, memoryReporter(), { mark: '' })).rejects.toThrow('a wipe scoped by an empty stamp would remove every namespace; name the stamp, or no scope to wipe everything');
    expect(cluster.asked.filter((args) => args[0] === 'delete')).toEqual([]);
  });
});
