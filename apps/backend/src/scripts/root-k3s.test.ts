import { describe, expect, it } from 'vitest';
import { pacedBy, runSteps, type Command } from '@koala/provision';
import { fakeCommands, memoryReporter } from '@koala/provision/testing';
import { rootK3sIn, rootK3sStep } from './root-k3s.js';

const NOW = new Date().toISOString();

const ready = async (args: readonly string[]): Promise<string> => {
  const said = args.join(' ');
  if (said.startsWith('get nodes') || said.includes('kube-dns')) return `True ${NOW}`;
  if (said.startsWith('get serviceaccount')) return 'serviceaccount/default\n';
  if (said.startsWith('get addons')) return 'ccm=a\ncoredns=b\nlocal-storage=c\nrolebindings=d\nruntimes=e\n';
  if (said.startsWith('get deployments')) return 'coredns=True\nlocal-path-provisioner=True\nmetrics-server=True\n';
  throw new Error(`asked kubectl ${said}`);
};

describe('root\'s k3s, as a step', () => {
  it('is the unit cluster.sh installs in this checkout, read through the kubeconfig k3s writes into its data folder', () => {
    expect(rootK3sIn('/opt/nowrinkles')).toEqual({ script: '/opt/nowrinkles/scripts/cluster.sh', cluster: 'provisioning-lunorica', kubeconfig: '/var/lib/rancher/k3s-provisioning-lunorica/kubeconfig.yaml' });
  });

  it('starts root\'s k3s through cluster.sh when its unit is not active, and is done once the description\'s check answers', async () => {
    const states = ['inactive', 'active'];
    const commands = fakeCommands((command: Command) => {
      if (command.command === 'systemctl' && command.args?.[0] === 'is-active') {
        const state = states.length > 1 ? states.shift()! : states[0]!;
        return { code: state === 'active' ? 0 : 3, stdout: `${state}\n` };
      }
      if (command.command === 'systemctl' && command.args?.includes('--property=InactiveExitTimestamp')) return { stdout: `@${Math.floor(Date.now() / 1000) - 1}\n` };
      if (command.command === 'systemctl') return { stdout: 'activating\n' };
      if (command.command === 'bash') return {};
      return undefined;
    });
    const reporter = memoryReporter();
    await runSteps([rootK3sStep(rootK3sIn('/opt/nowrinkles'), () => ready)], { commands, probing: { pace: pacedBy(async () => undefined) } }, reporter);
    expect(commands.ran.filter((command) => command.command === 'bash').map((command) => command.args)).toEqual([['/opt/nowrinkles/scripts/cluster.sh', 'create', 'provisioning-lunorica']]);
    expect(reporter.reported.at(-1)).toEqual({ kind: 'done', id: 'k3s' });
  });
});
