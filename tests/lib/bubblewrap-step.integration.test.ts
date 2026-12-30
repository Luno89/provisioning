import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { argvOf, CommandFailed, localCommands, runSteps, type CommandRunner, type Progress } from '@koala/provision';
import { containersOn, memoryReporter, throwawayLabel } from '@koala/provision/testing';
import { joinArgsOf } from '../../apps/local-agent/src/join/args.js';
import type { JoinContext } from '../../apps/local-agent/src/join/context.js';
import { BUBBLEWRAP_MARKER, MACHINE_UNINSTALL_SCRIPT } from '../../apps/local-agent/src/join/k3s-files.js';
import { joinPins } from '../../apps/local-agent/src/join/pins.js';
import { bubblewrapCommands, bubblewrapFault, bubblewrapStep } from '../../apps/local-agent/src/join/steps/bubblewrap.js';
import { joinWorld } from '../../apps/local-agent/src/testing/join-world.js';
import { commandsInSudoLog, DISTRIBUTIONS, PERSON, personWithSudo, REPO, SETUP_MADE_FOR, SUDO_LOG } from './distributions.js';
import { heldPackageCache, packageCache } from './package-cache.js';

const HOME = `/home/${PERSON}`;
const NODE_HOME = path.dirname(path.dirname(process.execPath));
const SANDBOXES_ALLOWED = ['seccomp=unconfined', 'apparmor=unconfined', 'systempaths=unconfined'].flatMap((option) => ['--security-opt', option]);
const KUBECONFIG = '/etc/rancher/k3s/k3s.yaml';
const SILENT: Progress = { line: () => undefined };

const UNDER_A_PARENT_THAT_OUTLIVES_IT = ['bash', '-c', '"$@"; exit $?', 'bash'];

const commandsIn = (container: string, outside: CommandRunner): CommandRunner => ({
  run: (command, progress) => outside.run({ command: 'docker', args: ['exec', '-u', PERSON, container, ...UNDER_A_PARENT_THAT_OUTLIVES_IT, ...argvOf(command)], ...(command.accept ? { accept: command.accept } : {}) }, progress),
});

function machineIn(commands: CommandRunner): JoinContext {
  const passes = async (args: string[]): Promise<boolean> => (await commands.run({ command: 'test', args, accept: [0, 1] }, SILENT)).code === 0;
  const { host } = joinWorld();
  return {
    args: joinArgsOf(['the-code', '--url', 'https://root.test']),
    pins: joinPins(),
    commands,
    folder: `${HOME}/koala`,
    agentDir: `${HOME}/.local/share/koala/machine`,
    node: process.execPath,
    agentPath: '',
    host: {
      ...host,
      home: HOME,
      executable: (file) => passes(['-x', file]),
      read: async (file) => (await passes(['-e', file]) ? (await commands.run({ command: 'cat', args: [file] }, SILENT)).stdout : undefined),
    },
  };
}

const FAMILIES = [
  { family: 'Fedora', ...DISTRIBUTIONS.Fedora, installs: ['dnf install -y bubblewrap'] },
  { family: 'AlmaLinux', ...DISTRIBUTIONS.AlmaLinux, installs: ['dnf install -y bubblewrap'] },
  { family: 'Ubuntu', ...DISTRIBUTIONS.Ubuntu, installs: ['apt-get update', 'apt-get install -y bubblewrap'] },
  { family: 'Debian', ...DISTRIBUTIONS.Debian, installs: ['apt-get update', 'apt-get install -y bubblewrap'] },
];

describe.each(FAMILIES)('the join\'s bubblewrap step on a fresh $family computer', ({ family, image, manager, sudoInstalled, installs }) => {
  it('installs the distribution\'s own package with exactly the commands it shows, nothing the next time, and what runs inside it reaches its workspace and not the cluster, the home or root', async () => {
    const progress: Progress = { line: (line) => { console.log(`[${family}] ${line}`); } };
    const cache = packageCache(image, manager, SETUP_MADE_FOR, homedir());
    await heldPackageCache(cache, async () => {
      const outside = localCommands(process.env);
      const containers = containersOn(outside, progress);
      const name = `koala-bubblewrap-${randomUUID().slice(0, 8)}`;
      await containers.run(name, [...throwawayLabel(), ...SANDBOXES_ALLOWED, '-v', `${REPO}:${REPO}:ro`, '-v', `${NODE_HOME}:${NODE_HOME}:ro`, ...cache.mounts, image, 'sleep', 'infinity']);
      try {
        const asRoot = (script: string) => containers.exec(name, ['bash', '-c', `${script} 2>&1`], { user: '0' });
        const ranAsRoot = async () => commandsInSudoLog(await asRoot(`touch ${SUDO_LOG} && cat ${SUDO_LOG}`));
        await asRoot(cache.prepared);
        await asRoot(personWithSudo(sudoInstalled));
        await asRoot([
          `echo 'Defaults !pam_acct_mgmt' > /etc/sudoers.d/no-account-check`,
          `mkdir -p ${path.dirname(KUBECONFIG)} ${HOME}/koala/shop ${HOME}/.agent ${HOME}/.ssh`,
          `echo made-up-cluster-key | tee ${KUBECONFIG} ${HOME}/.ssh/key > /dev/null`,
          `echo made-up-sign-in > ${HOME}/.agent/signed-in`,
          `chown -R ${PERSON} ${HOME} && chmod 644 ${KUBECONFIG}`,
        ].join(' && '));

        const machine = machineIn(commandsIn(name, outside));
        const fault = await bubblewrapFault(machine);
        expect(fault).toEqual({ kind: 'missing' });
        const commands = await bubblewrapCommands(machine, fault!);
        const first = memoryReporter();
        await runSteps([bubblewrapStep(commands)], machine, first);
        expect(first.reported.filter((entry) => entry.kind !== 'line').map((entry) => entry.kind)).toEqual(['started', 'done']);
        const shown = [...installs, `install -D -m 644 /dev/null ${BUBBLEWRAP_MARKER}`];
        expect(await ranAsRoot()).toEqual(shown);

        const again = memoryReporter();
        await runSteps([bubblewrapStep(commands)], machine, again);
        expect(again.reported.filter((entry) => entry.kind !== 'line').map((entry) => entry.kind)).toEqual(['started', 'already-done']);
        expect(await ranAsRoot()).toEqual(shown);

        expect((await machine.commands.run({ command: 'sudo', args: ['-n', 'cat', KUBECONFIG] }, SILENT)).stdout).toBe('made-up-cluster-key\n');
        const inside = async (script: string): Promise<{ code: number; stdout: string; stderr: string }> => JSON.parse(await containers.exec(name, [
          'env', `--chdir=${REPO}/apps/local-agent`, `HOME=${HOME}`, process.execPath, '--import', 'tsx', 'src/testing/confined-here.ts', `${HOME}/koala/shop`, `${HOME}/.agent`, script,
        ], { user: PERSON })) as { code: number; stdout: string; stderr: string };

        expect(await inside('cat ~/.agent/signed-in && echo work > made.txt && cat made.txt')).toMatchObject({ code: 0, stdout: 'made-up-sign-in\nwork\n' });
        expect(await asRoot(`cat ${HOME}/koala/shop/made.txt`)).toBe('work');
        for (const kept of [KUBECONFIG, `${HOME}/.ssh/key`]) expect(await inside(`cat ${kept}`), kept).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('No such file or directory') as unknown });
        const gained = await inside('sudo -n id; grep NoNewPrivs /proc/self/status; id -u');
        expect(gained.stdout).toMatch(/^NoNewPrivs:\s+1\n[1-9]\d*\n$/);
        expect(gained.stderr).not.toBe('');

        await asRoot(MACHINE_UNINSTALL_SCRIPT.slice(MACHINE_UNINSTALL_SCRIPT.indexOf('if [ -f /etc/koala/bubblewrap ]'), MACHINE_UNINSTALL_SCRIPT.indexOf('systemctl daemon-reload')));
        expect(await bubblewrapFault(machine)).toEqual({ kind: 'missing' });
        expect(await machine.host.read(BUBBLEWRAP_MARKER)).toBeUndefined();
      } catch (err) {
        if (err instanceof CommandFailed) throw new Error(`${err.message}: ${err.tail.join('\n')}`, { cause: err });
        throw err;
      } finally {
        await containers.remove(name);
      }
    });
  });
});
