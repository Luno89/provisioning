import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { pacedBy, runSteps, StepFailed, type Command, type CommandRunner } from '@koala/provision';
import { fakeCommands, memoryReporter } from '@koala/provision/testing';
import { endOf, kubectlThroughClusterAccess, rootK3s, rootK3sIn, rootK3sStep } from './root-k3s.js';

const spawned = vi.hoisted(() => ({ runs: [] as Array<{ command: string; args: readonly string[]; kubeconfig: string }> }));
const local = vi.hoisted(() => ({ given: [] as Array<Readonly<Record<string, string | undefined>>>, commands: undefined as CommandRunner | undefined }));

vi.mock('@koala/provision', async (actual) => ({
  ...(await actual<typeof import('@koala/provision')>()),
  localCommands: (env: Readonly<Record<string, string | undefined>>) => { local.given.push(env); return local.commands!; },
}));

vi.mock('../platform/index.js', async (actual) => ({
  ...(await actual<typeof import('../platform/index.js')>()),
  nodeProcesses: { run: async (run: { command: string; args: readonly string[] }) => { spawned.runs.push({ ...run, kubeconfig: readFileSync(run.args[1]!, 'utf8') }); return { code: 0, stdout: 'Ready', stderr: '' }; } },
}));

const UNIT_STARTED_SECONDS = Date.parse('2026-11-05T10:00:00Z') / 1000;
const READY_AFTER_START = '2026-11-05T10:00:05Z';

const ready = async (args: readonly string[]): Promise<string> => {
  const said = args.join(' ');
  if (said.startsWith('get nodes') || said.includes('kube-dns')) return `True ${READY_AFTER_START}`;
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
      if (command.command === 'systemctl' && command.args?.includes('--property=InactiveExitTimestamp')) return { stdout: `@${UNIT_STARTED_SECONDS}\n` };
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

describe('checking root\'s k3s, as an operator runs it on root', () => {
  it('starts the unit through this checkout\'s cluster.sh with the operator\'s environment, and tells them in their terminal when it fails and why', async () => {
    const commands = fakeCommands((command: Command) => {
      if (command.command === 'systemctl' && command.args?.[0] === 'is-active') return { code: 3, stdout: 'inactive\n' };
      if (command.command === 'bash') return { code: 1, stderr: 'k3s is not installed on this server\n' };
      return undefined;
    });
    local.commands = commands;
    const env = { PATH: '/usr/bin', HOME: '/root' };
    let said = '';

    const failure = await rootK3s(env, { write: (text: string) => { said += text; } }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(StepFailed);
    expect(local.given).toEqual([env]);
    expect(commands.ran.filter((command) => command.command === 'bash').map((command) => command.args)).toEqual([[fileURLToPath(new URL('../../../../scripts/cluster.sh', import.meta.url)), 'create', 'provisioning-lunorica']]);
    expect(said).toMatch(/\[1\] .*k3s/i);
    expect(said).toContain('failed:');
  });
});

describe('how the check of root\'s k3s ends for the operator\'s shell', () => {
  const ending = () => {
    let said = '';
    const program: { exitCode?: string | number | null | undefined } = {};
    return { terminal: { write: (text: string) => { said += text; } }, exit: program, said: () => said, exits: () => program.exitCode };
  };

  it('leaves the exit code alone once root\'s k3s answers', async () => {
    const out = ending();
    await endOf(Promise.resolve(), out.terminal, out.exit);
    expect(out.exits()).toBeUndefined();
    expect(out.said()).toBe('');
  });

  it('exits non-zero on a failed step, which its report already named, adding nothing', async () => {
    const out = ending();
    await endOf(Promise.reject(new StepFailed('k3s', 'root\'s k3s', 'k3s is not installed', [])), out.terminal, out.exit);
    expect(out.exits()).toBe(1);
    expect(out.said()).toBe('');
  });

  it('exits non-zero on anything else, saying why the check could not be made', async () => {
    const out = ending();
    await endOf(Promise.reject(new Error('the checkout has no cluster.sh')), out.terminal, out.exit);
    expect(out.exits()).toBe(1);
    expect(out.said()).toBe('root\'s k3s could not be checked: the checkout has no cluster.sh\n');
  });
});

describe('kubectl on root\'s k3s', () => {
  it('runs the repository\'s kubectl on the kubeconfig k3s keeps, read again at each call so a rewritten one is followed', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'koala-root-k3s-'));
    const root = { ...rootK3sIn('/opt/nowrinkles'), kubeconfig: join(folder, 'kubeconfig.yaml') };
    writeFileSync(root.kubeconfig, 'apiVersion: v1\nkind: Config\n# first\n');
    const kubectl = kubectlThroughClusterAccess(root);
    expect(await kubectl(['get', 'nodes'])).toBe('Ready');
    writeFileSync(root.kubeconfig, 'apiVersion: v1\nkind: Config\n# rewritten\n');
    await kubectl(['get', 'pods', '-A']);
    expect(spawned.runs.map((run) => [run.command.endsWith('/kubectl'), run.args.slice(2), run.kubeconfig.includes('rewritten')])).toEqual([[true, ['get', 'nodes'], false], [true, ['get', 'pods', '-A'], true]]);
  });
});
