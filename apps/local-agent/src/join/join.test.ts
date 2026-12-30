import { reopening } from '@koala/engine-core/reopening';
import { describe, expect, it } from 'vitest';
import { stoppingWith } from '@koala/engine-core/stops-with';
import { argvOf, CommandFailed, type CommandRunner } from '@koala/provision';
import { memoryReporter, type MemoryReporter } from '@koala/provision/testing';
import { TAILSCALED_FAILED } from '@koala/provision';
import { K3S_BINARY, K3S_MARKER, K3S_RESET, K3S_UNINSTALL } from '../machine-cluster.js';
import { AGENT_DIR, archive, HOME, INOTIFY_PROC, joinWorld, NODE, type World, type WorldOptions } from '../testing/join-world.js';
import { runJoin, type JoinDeps } from './join.js';
import { KEYLESS_JOINS_ANEW } from './steps/join-root.js';
import { K3S_CONFIG, K3S_FIREWALL, K3S_INOTIFY, K3S_MEMORY_FILE, K3S_NODE_PORTS_FILE, K3S_REGISTRIES, K3S_SUDOERS, MACHINE_K3S_RESET_SCRIPT, MACHINE_UNINSTALL_SCRIPT } from './k3s-files.js';
import { joinPins } from './pins.js';
import { clientKeysFrom, clientPublicJwkOf, MACHINE_REGISTRATION_REFUSED } from '@koala/engine-core/root-client';

const pins = joinPins();
const DOWNLOADS: Record<string, string> = {
  [pins.tailscale.url('amd64')]: archive({ [`tailscale_${pins.tailscale.version}_amd64/tailscale`]: 'ts', [`tailscale_${pins.tailscale.version}_amd64/tailscaled`]: 'tsd', [`tailscale_${pins.tailscale.version}_amd64/systemd/tailscaled.service`]: '[Unit]', [`tailscale_${pins.tailscale.version}_amd64/systemd/tailscaled.defaults`]: 'PORT=41641' }),
  [pins.k3sInstaller.url]: '#!/bin/sh\necho the k3s installer\n',
  [pins.k3s.url('amd64')]: 'k3s binary',
  [pins.helm.url('amd64')]: archive({ 'linux-amd64/helm': `${pins.helm.version}+g7bf0dd5` }),
  [`${pins.nvidia.repo}/gpgkey`]: '-----BEGIN PGP PUBLIC KEY BLOCK-----',
};

const UBUNTU = 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n';

interface Ran { code: number; said: string; root: MemoryReporter; asked: string[]; agents: string[]; searched: string[] }

const machine = (options: WorldOptions = {}): World => joinWorld({
  downloads: DOWNLOADS,
  ...options,
  files: { [`${AGENT_DIR}/bundle.sha256`]: `${'a'.repeat(64)}\n`, ...options.files },
});

async function join(world: World, argv: string[], answers: Record<string, boolean> = {}, more: Partial<JoinDeps> = {}, setUpAgents?: () => Promise<void>): Promise<Ran> {
  let said = '';
  const root = memoryReporter();
  const asked: string[] = [];
  const agents: string[] = [];
  const searched: string[] = [];
  world.tick();
  const code = await runJoin(['--url', 'https://root.test', ...argv], {
    host: world.host,
    commands: world.commands,
    terminal: { write: (text) => { said += text; } },
    ask: {
      yesNo: async (question) => {
        asked.push(question);
        return Object.entries(answers).find(([start]) => question.startsWith(start))?.[1] ?? false;
      },
      text: async (question, offered) => {
        asked.push(question);
        return offered;
      },
    },
    agentDir: AGENT_DIR,
    node: NODE,
    setUpAgents: async (choice, folder, agentPath) => {
      agents.push(`${choice} in ${folder}`);
      searched.push(agentPath);
      await setUpAgents?.();
    },
    rootReporter: () => root,
    every: () => ({ stop: () => undefined }),
    followReopening: reopening(1),
    rootReopening: reopening(1),
    ...more,
  });
  world.tick();
  return { code, said, root, asked, agents, searched };
}

const statesOf = (root: MemoryReporter): string[] => root.reported.filter((entry) => entry.kind !== 'line').map((entry) => `${entry.id} ${entry.kind}`);

describe('joining a fresh Linux machine with --yes', () => {
  it('joins root, the private network and installs k3s stopped, helm and the service, asking nothing, telling root each stage', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(ran.asked).toEqual([]);
    expect(statesOf(ran.root)).toEqual([
      'join started', 'join done',
      'tailscale started', 'tailscale done',
      'mesh started', 'mesh done',
      'k3s-config started', 'k3s-config done',
      'k3s-firewall started', 'k3s-firewall done',
      'k3s-uninstall started', 'k3s-uninstall done',
      'k3s-inotify started', 'k3s-inotify done',
      'k3s started', 'k3s done',
      'k3s-sudo started', 'k3s-sudo done',
      'helm started', 'helm done',
      'service started', 'service done',
    ]);
    expect(world.joins).toEqual([{ code: 'the-code', hostname: 'desk', rootDir: `${HOME}/koala`, os: 'Linux x86_64', replaces: '' }]);
    const saved = JSON.parse(world.files.get(`${HOME}/.config/koala/machine.json`)!) as { key: string };
    expect(saved).toEqual({ rootUrl: 'https://root.test', deviceId: 'device-1', rootDir: `${HOME}/koala`, key: expect.stringContaining('-----BEGIN PRIVATE KEY-----') as unknown });
    expect(world.modes.get(`${HOME}/.config/koala/machine.json`)).toBe(0o600);
    expect(world.registration.registered).toEqual([{ clientId: 'device-1', code: 'registration-code-1', keys: [{ ...clientPublicJwkOf(clientKeysFrom(saved.key)), alg: 'Ed25519', use: 'sig' }] }]);
    expect(world.files.get(K3S_CONFIG)).toBe('disable:\n  - traefik\n  - servicelb\ntls-san:\n  - 100.64.0.7\nwrite-kubeconfig-mode: "0640"\nwrite-kubeconfig-group: ada\n');
    expect(world.files.get(K3S_NODE_PORTS_FILE)).toContain('nodeport-addresses=127.0.0.1/32,100.64.0.0/10');
    expect(world.files.get(K3S_MEMORY_FILE)).toBe('kubelet-arg+:\n  - system-reserved=memory=2048Mi\n');
    expect(world.files.get(K3S_REGISTRIES)).toBe('mirrors:\n  "registry.root.test:5000":\n    endpoint:\n      - "http://registry.root.test:5000"\n');
    expect(world.files.get(K3S_UNINSTALL)).toBe(MACHINE_UNINSTALL_SCRIPT);
    expect(world.files.get(K3S_RESET)).toBe(MACHINE_K3S_RESET_SCRIPT);
    expect(world.executables.has(K3S_FIREWALL)).toBe(true);
    expect(world.files.get(K3S_MARKER)).toBe(`${pins.k3s.version}\n`);
    expect(world.files.get(K3S_BINARY)).toBe('k3s binary');
    expect(world.files.get(K3S_SUDOERS)).toBe('ada ALL=(root) NOPASSWD: /usr/bin/systemctl start k3s, /usr/bin/systemctl stop k3s, /usr/local/bin/k3s-killall.sh, /usr/local/lib/koala/machine-uninstall.sh, /usr/local/lib/koala/machine-k3s-reset.sh, /usr/bin/journalctl --unit k3s --follow --lines 1 --output json --no-pager\n');
    expect(world.modes.get(K3S_SUDOERS)).toBe(0o440);
    expect(world.files.get(`${HOME}/.local/share/koala/bin/helm`)).toBe(`${pins.helm.version}+g7bf0dd5`);
    expect(world.files.get(`${HOME}/.config/systemd/user/koala-machine.service`)).toContain(`ExecStart=${NODE} --use-system-ca ${AGENT_DIR}/agent.mjs\nWorkingDirectory=${HOME}/koala\n`);
    expect(ran.agents).toEqual([`all in ${HOME}/koala`]);
    expect(ran.said).toContain('This machine shows on Machines in a moment');
  });

  it('has k3s pull images through the caches it was given, beside root\'s registry', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', 'the-code', '--image-mirror', 'docker.io=http://127.0.0.1:5101']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.files.get(K3S_REGISTRIES)).toBe('mirrors:\n  "docker.io":\n    endpoint:\n      - "http://127.0.0.1:5101"\n  "registry.root.test:5000":\n    endpoint:\n      - "http://registry.root.test:5000"\n');
  });

  it('writes the rule that lets the agent start k3s without a password even while sudo still keeps the password the person gave, which says yes to anything', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.files.get(K3S_SUDOERS)).toContain('NOPASSWD: /usr/bin/systemctl start k3s');
  });

  it('asks sudo for the password once, and starts k3s never', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    await join(world, ['--yes', 'the-code']);
    expect(world.ran().filter((line) => line.startsWith('sudo -v'))).toHaveLength(1);
    expect(world.ran().some((line) => !line.startsWith('sudo -k -n -l ') && /systemctl (enable|start|restart).*k3s/.test(line))).toBe(false);
    expect(world.sudo()).toContainEqual(expect.stringMatching(/^sh \/tmp\/koala-join-\d+\/install\.sh$/));
  });

  it('joins the private network with the key in a file only the person reads, never on the command line', async () => {
    const world = machine({ executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    const up = world.ran().find((line) => line.startsWith('tailscale up'))!;
    expect(up).toMatch(/^tailscale up --login-server=https:\/\/mesh\.root\.test --auth-key=file:\/tmp\/koala-join-\d+\/mesh-key --accept-dns=false --force-reauth$/);
    expect(world.ran().join('\n')).not.toContain('hskey-the-mesh-key');
    expect(ran.said).not.toContain('hskey-the-mesh-key');
    expect([...world.files.keys()].some((file) => file.endsWith('/mesh-key'))).toBe(false);
    expect(ran.said).toContain('on the private network as 100.64.0.7');
  });

  it('stops, saying so, when Tailscale does not take the key root gave, rather than waiting for a machine that will never be online', async () => {
    const world = machine({ tailscale: { installed: true, keyRefused: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('Tailscale is NeedsLogin after joining https://mesh.root.test, so the key was not taken');
  });

  it('stops, saying tailscaled failed to start, when Tailscale it just installed never answers', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], tailscale: { daemonFailed: true } });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(TAILSCALED_FAILED);
    expect(statesOf(ran.root)).toContain('tailscale failed');
  });

  it('stops, saying tailscaled failed to start, when Tailscale never answers after joining the private network', async () => {
    const world = machine({ tailscale: { installed: true, daemonFailed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(TAILSCALED_FAILED);
    expect(statesOf(ran.root)).toContain('mesh failed');
  });

  it('makes the person Tailscale\'s operator, the one thing of the mesh it asks sudo for, and joins the mesh as them', async () => {
    const world = machine({ tailscale: { installed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.sudo().filter((line) => line.startsWith('tailscale'))).toEqual(['tailscale set --operator=ada']);
    expect(world.mesh).toMatchObject({ server: 'https://mesh.root.test', online: true, operator: 'ada' });
  });
});

describe('running the command again', () => {
  async function joinedTwice(between: (world: World) => void = () => undefined) {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    await join(world, ['--yes', 'first-code']);
    between(world);
    const sudoBefore = world.sudo().length;
    const ranBefore = world.ran().length;
    const again = await join(world, ['--yes', 'second-code']);
    expect(again.code, again.said).toBe(0);
    const ranAgain = world.ran().slice(ranBefore);
    expect(world.sudo().slice(sudoBefore)).toEqual([]);
    expect(ranAgain.filter((line) => line.startsWith('sudo -v'))).toEqual([]);
    return { world, again, ranAgain };
  }

  it('replaces the machine it joined as, finds every stage after the join already done but the agent, which it restarts on the new settings, asking no password', async () => {
    const { world, again } = await joinedTwice();
    expect(world.joins.map((body) => body.replaces)).toEqual(['', 'token-for-device-1']);
    expect(statesOf(again.root).filter((state) => !state.endsWith('started'))).toEqual([
      'join done', 'mesh already-done', 'k3s-config already-done', 'k3s-firewall already-done', 'k3s-uninstall already-done',
      'k3s-inotify already-done', 'k3s already-done', 'k3s-sudo already-done', 'helm already-done', 'service done',
    ]);
  });

  it('replaces an older sudoers rule missing a required command even when another NOPASSWD entry lets sudo -l succeed without a password', async () => {
    const world = machine({
      files: {
        '/etc/os-release': UBUNTU,
        '/etc/sudoers.d/koala-k3s': 'ada ALL=(root) NOPASSWD: /usr/bin/systemctl start k3s\n',
      },
      executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'],
    });
    const ran = await join(world, ['--yes', 'first-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(statesOf(ran.root)).toContain('k3s-sudo done');
    expect(world.files.get('/etc/sudoers.d/koala-k3s')).toContain('/usr/local/lib/koala/machine-k3s-reset.sh');
  });

  it('stops the agent that is running before it joins root again, so the agent never connects mid-join on the settings it rewrites, and starts it again at the end', async () => {
    const { world, again } = await joinedTwice();
    expect(world.agentRunningAtJoin).toEqual([false, false]);
    expect(statesOf(again.root)).toContain('service done');
    expect(world.service.activeSince).toBeDefined();
  });

  it('joins the private network again, asking no password, when its server has forgotten the machine though Tailscale still has its address', async () => {
    const { world, again, ranAgain } = await joinedTwice((joined) => { joined.mesh.online = false; });
    expect(statesOf(again.root)).toContain('mesh done');
    expect(ranAgain.filter((line) => line.startsWith('tailscale up'))).toHaveLength(1);
    expect(world.mesh.online).toBe(true);
  });

  it('restarts the service when machine.sh installed a newer agent since it started', async () => {
    const world = machine({ executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    await join(world, ['--yes', '--no-cluster', 'first-code']);
    world.tick();
    world.files.set(`${AGENT_DIR}/bundle.sha256`, `${'b'.repeat(64)}\n`);
    await world.host.writeOwn(`${AGENT_DIR}/bundle.sha256`, `${'b'.repeat(64)}\n`, 0o644);
    const again = await join(world, ['--yes', '--no-cluster', 'second-code']);
    expect(statesOf(again.root)).toContain('service done');
    expect(again.root.reported).toContainEqual({ kind: 'line', id: 'service', text: 'running as the koala-machine service (journalctl --user -u koala-machine to read it)' });
  });

  it('keeps the key of a join that stopped after root made the machine, so the next run replaces it', async () => {
    const world = machine({ refuse: (command) => (command.command === 'sudo' && command.args?.[0] === '-v' ? { code: 1, stderr: 'sudo: a password is required' } : undefined) });
    const first = await join(world, ['--yes', 'first-code']);
    expect(first.code).toBe(1);
    expect(first.said).toContain('failed: sudo did not let this run as root');
    expect(JSON.parse(world.files.get(`${HOME}/.config/koala/machine.json`)!)).toMatchObject({ deviceId: 'device-1', key: expect.stringContaining('-----BEGIN PRIVATE KEY-----') as unknown });
    await join(world, ['--yes', 'second-code']);
    expect(world.joins.map((body) => body.replaces)).toEqual(['', 'token-for-device-1']);
  });

  it('joins a machine that joined before machines had keys as a new one, saying its old entry stays on Machines for the person to remove', async () => {
    const world = machine({ files: { [`${HOME}/.config/koala/machine.json`]: JSON.stringify({ rootUrl: 'https://root.test', token: 'token-before-keys', deviceId: 'device-old', rootDir: `${HOME}/koala` }) } });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(world.joins.map((body) => [body.replaces, body.neverRegistered])).toEqual([['', undefined]]);
    expect(ran.said).toContain(KEYLESS_JOINS_ANEW);
  });

  it('names the machine root made when root knows no key of it, as after a registration root refused, so root replaces that entry', async () => {
    const world = machine();
    await join(world, ['--yes', '--no-cluster', 'first-code']);
    world.registration.registered.splice(0);
    await join(world, ['--yes', '--no-cluster', 'second-code']);
    expect(world.joins.map((body) => [body.replaces, body.neverRegistered])).toEqual([['', undefined], ['', 'device-1']]);
  });
});

const NVIDIA_CARD = 'Slot:\t01:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\tNVIDIA Corporation [10de]\nDevice:\tGA102 [GeForce RTX 3090] [2204]\nDriver:\tnvidia\n';
const AMD_CARD = 'Slot:\t03:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\tAdvanced Micro Devices, Inc. [AMD/ATI] [1002]\nDevice:\tNavi 48 [Radeon AI PRO R9700] [7551]\nDriver:\tamdgpu\n';

describe('how many files k3s\'s pods may watch', () => {
  const fresh = (inotify?: { instances: number; watches: number }) => machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], ...(inotify ? { inotify } : {}) });

  it('raises the kernel\'s inotify limits that Fedora leaves at 128 watchers, which a GPU device plugin crashes on, in a file of Koala\'s own applied at once under the same sudo', async () => {
    const world = fresh({ instances: 128, watches: 8192 });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.files.get(K3S_INOTIFY)).toBe('fs.inotify.max_user_instances = 512\nfs.inotify.max_user_watches = 524288\n');
    expect(world.modes.get(K3S_INOTIFY)).toBe(0o644);
    expect(world.sudo()).toContain(`sysctl -p ${K3S_INOTIFY}`);
    expect(world.files.get(INOTIFY_PROC.instances)).toBe('512\n');
    expect(world.files.get(INOTIFY_PROC.watches)).toBe('524288\n');
    expect(world.ran().filter((line) => line.startsWith('sudo -v'))).toHaveLength(1);
  });

  it('never lowers a limit the machine already has higher, raising only the other', async () => {
    const world = fresh({ instances: 128, watches: 1048576 });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.files.get(K3S_INOTIFY)).toBe('fs.inotify.max_user_instances = 512\nfs.inotify.max_user_watches = 1048576\n');
    expect(world.files.get(INOTIFY_PROC.watches)).toBe('1048576\n');
  });

  it('leaves a machine whose limits are already high enough as it is, and says so', async () => {
    const world = fresh({ instances: 8192, watches: 1048576 });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(statesOf(ran.root)).toContain('k3s-inotify already-done');
    expect(world.files.has(K3S_INOTIFY)).toBe(false);
    expect(world.ran().some((line) => line.includes('sysctl'))).toBe(false);
    expect(ran.said).toContain('this machine already lets k3s\'s pods watch enough files (fs.inotify.max_user_instances 8192, fs.inotify.max_user_watches 1048576); Koala leaves them as they are');
  });

  it('is removed with the rest of what the join installed', () => {
    expect(MACHINE_UNINSTALL_SCRIPT).toContain(K3S_INOTIFY);
  });

  it('stops, saying why, when the kernel does not say its limits', async () => {
    const world = fresh();
    world.files.delete(INOTIFY_PROC.instances);
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(`${INOTIFY_PROC.instances} could not be read`);
    expect(world.files.has(K3S_MARKER)).toBe(false);
  });
});

describe('where the machine agent looks for coding agents', () => {
  const pathOfUnit = (world: World): string => /^Environment=PATH=(.*)$/m.exec(world.files.get(`${HOME}/.config/systemd/user/koala-machine.service`) ?? '')?.[1] ?? '';

  it('finds Claude Code in ~/.local/bin, where its own installer puts it, though the shell the join ran in did not have that folder', async () => {
    const world = machine({ tailscale: { installed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl', `${HOME}/.local/bin/claude`] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.host.env.PATH).not.toContain('.local/bin');
    expect(world.onPath('claude', pathOfUnit(world))).toBe(`${HOME}/.local/bin/claude`);
    expect(world.onPath('claude', ran.searched[0]!)).toBe(`${HOME}/.local/bin/claude`);
  });

  it('keeps the join shell\'s folders first, in their order, adding the person\'s own bin folders once', async () => {
    const world = machine({ tailscale: { installed: true }, path: `${HOME}/bin:/usr/local/bin:/usr/bin:/usr/sbin:/bin`, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(pathOfUnit(world)).toBe(`${HOME}/bin:/usr/local/bin:/usr/bin:/usr/sbin:/bin:${HOME}/.local/bin`);
  });

  it('finds what npm installed globally under nvm\'s default Node.js, though the join\'s shell never loaded nvm', async () => {
    const world = machine({ tailscale: { installed: true }, nvmDefault: 'v22.11.0', files: { [`${HOME}/.nvm/nvm.sh`]: 'nvm' }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl', `${HOME}/.nvm/versions/node/v22.11.0/bin/codex`] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.onPath('codex', pathOfUnit(world))).toBe(`${HOME}/.nvm/versions/node/v22.11.0/bin/codex`);
  });

  it('says so, and joins, when nvm is there but names no default Node.js', async () => {
    const world = machine({ tailscale: { installed: true }, nvmDefault: false, files: { [`${HOME}/.nvm/nvm.sh`]: 'nvm' }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(ran.said).toContain('nvm names no default Node.js installed here (N/A: version "default" is not yet installed.)');
    expect(ran.said).toContain('nvm alias default');
  });

  it('finds what npm installed globally into the person\'s own npm prefix', async () => {
    const world = machine({ tailscale: { installed: true }, npmPrefix: `${HOME}/.npm-global`, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl', '/usr/bin/npm', `${HOME}/.npm-global/bin/codex`] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.onPath('codex', pathOfUnit(world))).toBe(`${HOME}/.npm-global/bin/codex`);
  });
});

describe('a machine with k3s of the person\'s own', () => {
  it('leaves it alone: no question, nothing of k3s installed or changed, no helm', async () => {
    const world = machine({ executables: [K3S_BINARY, '/usr/bin/systemctl', '/usr/bin/journalctl', '/usr/bin/nvidia-smi'], files: { '/etc/os-release': UBUNTU } });
    const ran = await join(world, ['the-code'], { 'Tailscale': true });
    expect(ran.code, ran.said).toBe(0);
    expect(ran.said).toContain('this machine already runs k3s of its own; Koala leaves it alone and runs no apps here');
    expect(ran.asked.filter((question) => /k3s|NVIDIA/.test(question))).toEqual([]);
    expect(statesOf(ran.root).map((state) => state.split(' ')[0])).not.toContain('k3s');
    expect(world.sudo().filter((line) => /k3s|rancher|sudoers/.test(line))).toEqual([]);
    expect(world.files.has(K3S_MARKER)).toBe(false);
    expect(statesOf(ran.root).some((state) => state.startsWith('helm'))).toBe(false);
  });
});

describe('asking the person', () => {
  it('asks y/N for each install, and the folder, unless --yes', async () => {
    const world = machine({ executables: ['/usr/bin/systemctl', '/usr/bin/journalctl', '/usr/bin/nvidia-smi'], files: { '/etc/os-release': UBUNTU }, pci: NVIDIA_CARD });
    const ran = await join(world, ['the-code'], { 'Tailscale': true, 'Koala runs apps': true, 'This machine has an NVIDIA GPU': true });
    expect(ran.asked).toEqual([
      'Which folder may Koala work in?',
      'Tailscale isn\'t installed. Koala reaches this machine through it, privately. Install it?',
      `Koala runs apps and workspaces here in k3s, started only while there is work and stopped after. Install k3s ${pins.k3s.version} (asks for sudo once)?`,
      `This machine has an NVIDIA GPU. Install NVIDIA's CDI support (nvidia-container-toolkit ${pins.nvidia.version}, from NVIDIA's own repository) so apps here can use it?`,
    ]);
    expect(ran.agents).toEqual([`ask in ${HOME}/koala`]);
  });

  it('stops before joining root when the person declines Tailscale, which the machine takes work over', async () => {
    const world = machine();
    const ran = await join(world, ['the-code'], {});
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('stopped: this machine needs the private network to take work');
    expect(world.joins).toEqual([]);
    expect(ran.root.reported).toEqual([]);
  });

  it('runs only the coding agents when the person declines k3s, saying how to add it later', async () => {
    const world = machine({ tailscale: { installed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['the-code'], {});
    expect(ran.code, ran.said).toBe(0);
    expect(ran.said).toContain('without it Koala runs only your coding agents here; run this command again to add it');
    expect(world.files.has(K3S_MARKER)).toBe(false);
  });

  it('works only in a folder of its own', async () => {
    const ran = await join(machine(), ['--yes', '--folder', HOME, 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(`Koala works in a folder of its own, never ${HOME}`);
  });

  it('refuses to run as root, since the agents it finds are the person\'s', async () => {
    const ran = await join(machine({ uid: 0 }), ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('run this as yourself, not root: the agents it finds are yours');
  });
});

describe('bubblewrap, which coding agents run inside', () => {
  const FEDORA = 'ID=fedora\nVERSION_ID=44\n';
  const NOTED = 'install -D -m 644 /dev/null /etc/koala/bubblewrap';
  const without = (osRelease: string, extra: Partial<WorldOptions> = {}) => machine({ tailscale: { installed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], bubblewrap: { installed: false }, ...extra, files: { '/etc/os-release': osRelease, ...extra.files } });
  const packageCommands = (world: World) => world.sudo().filter((line) => /apt-get|dnf|apparmor|bwrap|bubblewrap/.test(line));
  const RESTRICTED = { '/proc/sys/kernel/apparmor_restrict_unprivileged_userns': '1\n' };

  it('asks, showing why and exactly what runs as root, and installs the distribution\'s own package before it looks for the agents', async () => {
    const world = without(FEDORA);
    const ran = await join(world, ['--no-cluster', 'the-code'], { 'Install bubblewrap': true });
    expect(ran.code, ran.said).toBe(0);
    expect(ran.said).toContain('bubblewrap is not installed here. Coding agents and Koala\'s commands run only inside it, so they reach their own workspace and not your other files or this machine\'s cluster. This runs as root:\n    sudo dnf install -y bubblewrap\n    sudo install -D -m 644 /dev/null /etc/koala/bubblewrap\n');
    expect(ran.asked).toContain('Install bubblewrap?');
    expect(packageCommands(world)).toEqual(['dnf install -y bubblewrap', NOTED]);
    expect(world.files.has('/etc/koala/bubblewrap')).toBe(true);
    expect(statesOf(ran.root)).toContain('bubblewrap done');
  });

  it('on Debian or Ubuntu reads the package lists first', async () => {
    const world = without(UBUNTU);
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(ran.said).toContain(`    sudo apt-get update\n    sudo apt-get install -y bubblewrap\n    sudo ${NOTED}\n`);
    expect(packageCommands(world)).toEqual(['apt-get update', 'apt-get install -y bubblewrap', NOTED]);
  });

  it('where Ubuntu\'s AppArmor keeps programs from making a sandbox, lets bubblewrap through with Ubuntu\'s own profile for it', async () => {
    const world = without(UBUNTU, { files: RESTRICTED });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    const commands = [
      'apt-get update',
      'apt-get install -y bubblewrap apparmor-profiles',
      'install -D -m 644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/bwrap-userns-restrict',
      'apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict',
    ];
    expect(packageCommands(world)).toEqual([...commands, NOTED]);
    expect(ran.said).toContain([...commands, NOTED].map((line) => `    sudo ${line}\n`).join(''));

    const installed = without(UBUNTU, { files: RESTRICTED, bubblewrap: { installed: '0.9.0' } });
    const again = await join(installed, ['--yes', '--no-cluster', 'the-code']);
    expect(again.code, again.said).toBe(0);
    expect(packageCommands(installed)).toEqual(commands);
  });

  it('asks nothing and runs nothing as root for it on a machine that already has one that works', async () => {
    const world = without(FEDORA, { bubblewrap: { installed: '0.11.0' } });
    const ran = await join(world, ['--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(ran.asked.filter((question) => question.includes('bubblewrap'))).toEqual([]);
    expect(packageCommands(world)).toEqual([]);
    expect(statesOf(ran.root).some((state) => state.startsWith('bubblewrap'))).toBe(false);
  });

  it('joins without it when the person declines, saying no agent runs until it is there', async () => {
    const world = without(FEDORA);
    const ran = await join(world, ['--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(packageCommands(world)).toEqual([]);
    expect(ran.said).toContain('without it Koala runs no coding agents and no commands here; run this command again to add it');
  });

  it('stops, saying why, when the distribution\'s package is older than what Koala needs', async () => {
    const world = without(UBUNTU, { bubblewrap: { installed: '0.4.0', offered: '0.4.0' } });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.root.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'bubblewrap', why: expect.stringContaining('bubblewrap 0.4.0 is installed here, and coding agents need 0.6.1 or newer') as unknown });
  });

  it.each([
    { ended: 'exited, saying nothing', answer: { code: 137 }, why: 'bwrap exited with 137, saying nothing' },
    { ended: 'was stopped', answer: { signal: 'SIGKILL' }, why: 'bwrap was stopped by SIGKILL, saying nothing' },
    { ended: 'exited, saying why', answer: { code: 1, stderr: 'bwrap: Creating new namespace failed' }, why: 'bwrap exited with 1, saying: bwrap: Creating new namespace failed' },
  ])('stops, saying how it ended, when the bubblewrap it installed $ended', async ({ answer, why }) => {
    const world = without(FEDORA, { refuse: (command) => (command.command === '/usr/bin/bwrap' && command.args?.[0] !== '--version' ? answer : undefined) });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.root.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'bubblewrap', why: `bubblewrap cannot make a sandbox here, and coding agents run only inside it: ${why}` });
  });

  it('says how to get it, and installs nothing, on a system Koala has no package command for, and on one whose kernel keeps every sandbox from being made', async () => {
    const arch = without('ID=arch\n');
    const ran = await join(arch, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(ran.said).toContain('Install your system\'s bubblewrap package');
    expect(packageCommands(arch)).toEqual([]);

    const off = without(FEDORA, { bubblewrap: { installed: '0.11.0' }, files: { '/proc/sys/user/max_user_namespaces': '0\n' }, refuse: (command) => (command.command === '/usr/bin/bwrap' && command.args?.[0] !== '--version' ? { code: 1, stderr: 'bwrap: No permissions to create a new namespace' } : undefined) });
    const said = await join(off, ['--yes', '--no-cluster', 'the-code']);
    expect(said.code, said.said).toBe(0);
    expect(said.said).toContain('user namespaces are turned off here');
    expect(packageCommands(off)).toEqual([]);
  });

  it('offers a Mac no bubblewrap, which only Linux has', async () => {
    const world = without('', { platform: 'darwin' });
    const ran = await join(world, ['--no-service', 'the-code']);
    expect(ran.asked.filter((question) => question.includes('bubblewrap'))).toEqual([]);
    expect(packageCommands(world)).toEqual([]);
  });
});

describe('NVIDIA\'s CDI support on a machine with an NVIDIA GPU', () => {
  const gpu = (osRelease: string, extra: Partial<WorldOptions> = {}) => machine({ executables: ['/usr/bin/systemctl', '/usr/bin/journalctl', '/usr/bin/nvidia-smi', ...(extra.executables ?? [])], files: { '/etc/os-release': osRelease }, pci: NVIDIA_CARD, ...(extra.refuse ? { refuse: extra.refuse } : {}), ...(extra.downloads ? { downloads: extra.downloads } : {}) });

  it('on Debian or Ubuntu, adds NVIDIA\'s own repository under the pinned key and installs the pinned packages, then keeps its CDI spec fresh', async () => {
    const world = gpu(UBUNTU);
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    const cdi = world.sudo().slice(world.sudo().findIndex((line) => line.includes('koala-nvidia-container-toolkit.asc')));
    expect(cdi.slice(0, 7)).toEqual([
      expect.stringMatching(/^install -D -m 644 \S+\/gpgkey \/usr\/share\/keyrings\/koala-nvidia-container-toolkit\.asc$/) as unknown,
      expect.stringMatching(/^install -D -m 644 \S+ \/etc\/apt\/sources\.list\.d\/koala-nvidia-container-toolkit\.list$/) as unknown,
      'apt-get update -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/koala-nvidia-container-toolkit.list -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0',
      'apt-get install -y nvidia-container-toolkit=1.20.1-1 nvidia-container-toolkit-base=1.20.1-1 libnvidia-container-tools=1.20.1-1 libnvidia-container1=1.20.1-1',
      'systemctl enable --now nvidia-cdi-refresh.path',
      'systemctl start nvidia-cdi-refresh.service',
      expect.stringMatching(/^install -D -m 644 \S+ \/etc\/koala\/nvidia-cdi$/) as unknown,
    ]);
    expect(world.files.get('/etc/apt/sources.list.d/koala-nvidia-container-toolkit.list')).toBe('deb [signed-by=/usr/share/keyrings/koala-nvidia-container-toolkit.asc] https://nvidia.github.io/libnvidia-container/stable/deb/$(ARCH) /\n');
    expect(world.files.get('/etc/koala/nvidia-cdi')).toBe('apt\n');
  });

  it('on Fedora or RHEL, adds NVIDIA\'s own repository with the pinned key and installs the pinned packages', async () => {
    const world = gpu('ID=fedora\n');
    await join(world, ['--yes', 'the-code']);
    expect(world.files.get('/etc/yum.repos.d/koala-nvidia-container-toolkit.repo')).toBe('[koala-nvidia-container-toolkit]\nname=NVIDIA Container Toolkit, added by Koala\nbaseurl=https://nvidia.github.io/libnvidia-container/stable/rpm/$basearch\nrepo_gpgcheck=1\ngpgcheck=0\nenabled=1\ngpgkey=file:///etc/pki/rpm-gpg/KOALA-NVIDIA-CONTAINER-TOOLKIT\n');
    expect(world.sudo()).toContain('dnf install -y nvidia-container-toolkit-1.20.1-1 nvidia-container-toolkit-base-1.20.1-1 libnvidia-container-tools-1.20.1-1 libnvidia-container1-1.20.1-1');
    expect(world.files.get('/etc/koala/nvidia-cdi')).toBe('dnf\n');
  });

  it('installs nothing, saying so, when the key it downloads is not the one Koala pins', async () => {
    const world = gpu(UBUNTU, { downloads: { ...DOWNLOADS, [`${pins.nvidia.repo}/gpgkey`]: 'tampered' } });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('failed: NVIDIA\'s package signing key from https://nvidia.github.io/libnvidia-container/gpgkey is not the one Koala pins (its sha256 differs); nothing was installed');
    expect(world.sudo().some((line) => line.includes('nvidia'))).toBe(false);
    expect(ran.root.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'nvidia-cdi', why: expect.stringContaining('is not the one Koala pins') as unknown });
  });

  it('says how to install it by hand, and installs nothing, on a system NVIDIA\'s repository does not serve', async () => {
    const world = gpu('ID=arch\n');
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.said).toMatch(/NVIDIA's CDI support is not offered on this system, so its GPUs are not used\. Install nvidia-container-toolkit 1\.20\.1-1 as https:\/\/docs\.nvidia\.com\/.+ says, enable nvidia-cdi-refresh\.path, then run this command again\./);
    expect(world.sudo().some((line) => line.includes('nvidia'))).toBe(false);
  });

  it('only notices the CDI support the person already has, and installs nothing', async () => {
    const world = gpu(UBUNTU, { executables: ['/usr/bin/nvidia-cdi-hook', '/usr/bin/nvidia-container-runtime'] });
    const ran = await join(world, ['the-code'], { 'Tailscale': true, 'Koala runs apps': true });
    expect(ran.asked.some((question) => question.includes('NVIDIA'))).toBe(false);
    expect(statesOf(ran.root)).toContain('nvidia-cdi already-done');
    expect(world.sudo().some((line) => line.includes('nvidia'))).toBe(false);
  });

  it('offers the toolkit on a machine with NVIDIA\'s CDI hook but not its container runtime, which the device plugin runs under', async () => {
    const world = gpu(UBUNTU, { executables: ['/usr/bin/nvidia-cdi-hook'] });
    const ran = await join(world, ['the-code'], { 'Tailscale': true, 'Koala runs apps': true, 'This machine has an NVIDIA GPU': true });
    expect(ran.asked.some((question) => question.startsWith('This machine has an NVIDIA GPU'))).toBe(true);
    expect(world.sudo().some((line) => line.startsWith('apt-get install -y nvidia-container-toolkit=1.20.1-1'))).toBe(true);
  });

  const nothingOfNvidia = async (pci: string | false): Promise<Ran> => {
    const world = machine({ executables: ['/usr/bin/systemctl', '/usr/bin/journalctl', '/usr/bin/nvidia-smi'], files: { '/etc/os-release': UBUNTU }, pci });
    const ran = await join(world, ['the-code'], { 'Tailscale': true, 'Koala runs apps': true });
    expect(ran.asked.some((question) => question.includes('NVIDIA'))).toBe(false);
    expect(world.sudo().some((line) => line.includes('nvidia'))).toBe(false);
    return ran;
  };

  it('asks nothing of NVIDIA on a machine whose only GPUs are AMD, though nvidia-smi is installed', async () => {
    const ran = await nothingOfNvidia(AMD_CARD);
    expect(ran.code, ran.said).toBe(0);
  });

  it('says it cannot tell whether there is an NVIDIA GPU when lspci is not installed, and installs nothing of NVIDIA', async () => {
    const ran = await nothingOfNvidia(false);
    expect(ran.said).toContain('lspci is not installed here, so Koala cannot tell whether this machine has an NVIDIA GPU for its apps; install pciutils and run this command again');
  });

  it('installs nothing when the person declines, saying the GPU goes unused', async () => {
    const world = gpu(UBUNTU);
    const ran = await join(world, ['the-code'], { 'Tailscale': true, 'Koala runs apps': true });
    expect(ran.said).toContain('without it apps here cannot use the NVIDIA GPU; run this command again to add it');
    expect(world.sudo().some((line) => line.includes('nvidia'))).toBe(false);
  });
});

describe('a GPU whose driver is not installed', () => {
  const card = (vendor: string, device: string, driver?: string): string => `Slot:\t01:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\t${vendor}\nDevice:\t${device}\n${driver ? `Driver:\t${driver}\n` : ''}`;
  const NOUVEAU_3090 = card('NVIDIA Corporation [10de]', 'GA102 [GeForce RTX 3090] [2204]', 'nouveau');
  const BARE_NAVI = card('Advanced Micro Devices, Inc. [AMD/ATI] [1002]', 'Navi 31 [Radeon RX 7900 XT/7900 XTX] [744c]');
  const driverLines = (said: string): string[] => said.split('\n').map((line) => line.trim()).filter((line) => /driver/i.test(line));

  it('says which card is there without its driver, for NVIDIA and AMD alike, with no instructions, and joins anyway', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], pci: `${NOUVEAU_3090}\n${BARE_NAVI}` });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(driverLines(ran.said)).toEqual([
      'This machine has 1 × NVIDIA GA102 [GeForce RTX 3090], and its driver is not installed: apps here cannot use it until it is.',
      'This machine has 1 × AMD Navi 31 [Radeon RX 7900 XT/7900 XTX], and its driver is not installed: apps here cannot use it until it is.',
    ]);
  });

  it('says it cannot tell when lspci is not installed, rather than saying nothing', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], pci: false });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(driverLines(ran.said)).toEqual(['lspci is not installed here, so Koala cannot tell whether a GPU here is missing its driver']);
  });

  it('says nothing of drivers on a machine whose cards all have theirs', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], pci: card('NVIDIA Corporation [10de]', 'GA102 [GeForce RTX 3090] [2204]', 'nvidia') });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(driverLines(ran.said)).toEqual([]);
  });
});

describe('a join that fails', () => {
  it('says where and why, tells root the same why, and installs nothing from a download that is not the one Koala pins', async () => {
    const world = machine({ executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], downloads: { ...DOWNLOADS, [pins.k3s.url('amd64')]: 'tampered' } });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(`failed: k3s ${pins.k3s.version} from ${pins.k3s.url('amd64')} is not the one Koala pins (its sha256 differs); nothing was installed`);
    expect(ran.root.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'k3s' });
    expect(world.files.has(K3S_BINARY)).toBe(false);
    expect(world.files.has(K3S_MARKER)).toBe(false);
  });

  it('stops, saying why, when root names no private network', async () => {
    const world = machine({ tailscale: { installed: true }, root: () => ({ status: 200, body: { env: { KOALA_ROOT_URL: 'https://root.test', KOALA_DEVICE_ID: 'd', KOALA_REGISTRATION_TOKEN: 'c', KOALA_ROOT_DIR: '/home/ada/koala' } } }) });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('failed: Koala\'s root named no private network for this machine, and a machine takes work only over it');
  });

  it('stops at the join with what to do when root refuses the code the machine registers with, keeping which machine root made', async () => {
    const world = machine({ tailscale: { installed: true }, root: (body) => ({ status: 200, body: { env: { KOALA_ROOT_URL: 'https://root.test', KOALA_DEVICE_ID: 'device-1', KOALA_REGISTRATION_TOKEN: 'a-code-root-never-made', KOALA_ROOT_DIR: String(body.rootDir), MESH_LOGIN_SERVER: 'https://mesh.root.test', MESH_AUTH_KEY: 'k' } } }) });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(`failed: ${MACHINE_REGISTRATION_REFUSED}`);
    expect(ran.root.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'join' });
    expect(world.registration.registered).toEqual([]);
    expect(JSON.parse(world.files.get(`${HOME}/.config/koala/machine.json`)!)).toMatchObject({ deviceId: 'device-1' });
  });

  it('stops, naming what is missing, when root gives no code to register with', async () => {
    const world = machine({ tailscale: { installed: true }, root: () => ({ status: 200, body: { env: { KOALA_ROOT_URL: 'https://root.test', KOALA_DEVICE_ID: 'd', KOALA_ROOT_DIR: '/home/ada/koala', MESH_LOGIN_SERVER: 'https://mesh.root.test', MESH_AUTH_KEY: 'k' } } }) });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('failed: Koala\'s answer to the join named no registrationCode');
  });

  it('says what root answered when it refuses the code', async () => {
    const world = machine({ tailscale: { installed: true }, root: () => ({ status: 401, body: 'that command has expired or was already used: make a new one on Machines' }) });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.said).toContain('failed: Koala refused this machine (401): that command has expired or was already used: make a new one on Machines');
  });

  it('installs nothing of k3s when Tailscale gives the machine no private address', async () => {
    const world = machine({ tailscale: { installed: true, noAddress: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', 'the-code'], {});
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('Tailscale gives this machine no private address, so Koala could not reach its cluster');
    expect(world.files.has(K3S_CONFIG)).toBe(false);
  });
});

describe('a join that ends on this machine before it finishes', () => {
  it('stops the command running when it is stopped on this machine, tells root the stage it stopped in, naming the signal, and runs no step after', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const told = memoryReporter();
    let stop: (signal: string) => void = () => undefined;
    let inK3s = false;
    let killed = false;
    let released = false;
    const commands: CommandRunner = {
      run: async (command, progress) => {
        if (!inK3s || !command.sudo) return world.commands.run(command, progress);
        inK3s = false;
        const stopping = stoppingWith();
        if (!stopping) throw new Error('the step\'s command was started outside the join\'s stop');
        const ended = new Promise<never>((_, fail) => { stopping.addEventListener('abort', () => { killed = true; fail(new CommandFailed(argvOf(command), { signal: 'SIGKILL' }, [])); }, { once: true }); });
        stop('SIGHUP');
        return ended;
      },
    };
    const ran = await join(world, ['--yes', 'the-code'], {}, {
      commands,
      onStop: (stopped) => { stop = stopped; return () => { released = true; }; },
      rootReporter: () => ({ ...told, started: async (step) => { await told.started(step); if (step.id === 'k3s') inK3s = true; } }),
    });
    expect(ran.code).toBe(130);
    expect(killed).toBe(true);
    expect(ran.said).toContain('stopped: the join was stopped on this machine (SIGHUP) before it finished');
    expect(statesOf(told).slice(-2)).toEqual(['k3s started', 'k3s failed']);
    expect(told.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'k3s', why: 'the join was stopped on this machine (SIGHUP) before it finished' });
    expect(world.files.has(`${HOME}/.local/share/koala/bin/helm`)).toBe(false);
    expect(released).toBe(true);
  });

  it('ends before any step starts when it is stopped while it plans, telling root nothing', async () => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', 'the-code'], {}, { onStop: (stopped) => { stopped('SIGINT'); return () => undefined; } });
    expect(ran.code).toBe(130);
    expect(ran.root.reported).toEqual([]);
    expect(world.joins).toEqual([]);
  });

  const endedByItsOwnError = (more: Partial<JoinDeps> = {}): Promise<Ran> => {
    const world = machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const host = { ...world.host, writeOwn: async (file: string, content: string, mode: number) => {
      if (content.includes('agentsNotSetUp')) throw new Error('no space left on device');
      await world.host.writeOwn(file, content, mode);
    } };
    return join(world, ['--yes', 'the-code'], {}, { host, ...more }, async () => { throw new Error('npm is not installed'); });
  };

  it('tells root it stopped after the stage it last finished, with why, when an error of its own ends it once the code was used', async () => {
    const ran = await endedByItsOwnError();
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('stopped: no space left on device');
    expect(ran.root.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'helm', why: expect.stringMatching(/^after .+ was done, the join stopped: no space left on device$/) as unknown });
  });

  it('says root could not be told it stopped, and still ends saying why, when root does not take the news', async () => {
    const told = memoryReporter();
    const ran = await endedByItsOwnError({ rootReporter: () => ({ ...told, failed: async () => { throw new Error('root.test did not answer'); } }) });
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('stopped: no space left on device');
    expect(ran.said).toContain('root could not be told the join stopped: root.test did not answer');
  });
});

describe('the settings this machine kept from its last join', () => {
  const SETTINGS = `${HOME}/.config/koala/machine.json`;

  it('stops at the join, naming the file, why and what to do, and makes no machine, when they are not the settings Koala writes', async () => {
    const world = machine({ tailscale: { installed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], files: { [SETTINGS]: 'not what Koala writes' } });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(`failed: ${SETTINGS} is not the settings Koala writes (`);
    expect(ran.said).toContain(`If this machine is on Machines already, remove it there; then delete ${SETTINGS} and run this command again.`);
    expect(ran.root.reported.at(-1)).toMatchObject({ kind: 'failed', id: 'join' });
    expect(world.joins).toEqual([]);
    expect(world.files.get(SETTINGS)).toBe('not what Koala writes');
    expect(ran.agents).toEqual([]);
  });

  it('stops the same way when they name no root', async () => {
    const world = machine({ tailscale: { installed: true }, files: { [SETTINGS]: '{"deviceId":"device-1"}' } });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(`failed: ${SETTINGS} is not the settings Koala writes (it names no root)`);
    expect(world.joins).toEqual([]);
  });

  it('stops, saying how to make them readable, when they cannot be read', async () => {
    const world = machine({ tailscale: { installed: true } });
    const reads = world.host.readOwn;
    world.host.readOwn = async (file) => {
      if (file === SETTINGS) throw new Error(`${SETTINGS} could not be read: EACCES: permission denied, open '${SETTINGS}'`);
      return reads(file);
    };
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(`failed: ${SETTINGS} could not be read: EACCES: permission denied, open '${SETTINGS}'. Make it yours and readable only by you (chown ${world.host.user} ${SETTINGS}; chmod 600 ${SETTINGS}), then run this command again.`);
    expect(world.joins).toEqual([]);
  });
});

describe('setting up the coding agents', () => {
  const SETTINGS = `${HOME}/.config/koala/machine.json`;

  it('still joins when it fails, keeping why in the machine\'s settings for its agent to report, not as a warning', async () => {
    const world = machine({ tailscale: { installed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    const ran = await join(world, ['--yes', '--no-cluster', 'the-code'], {}, {}, async () => { throw new Error('the ACP registry could not be reached'); });
    expect(ran.code, ran.said).toBe(0);
    expect(statesOf(ran.root)).toContain('service done');
    expect(JSON.parse(world.files.get(SETTINGS)!)).toMatchObject({ deviceId: 'device-1', agentsNotSetUp: 'the ACP registry could not be reached' });
    expect(ran.said).toContain('The coding agents are not set up: the ACP registry could not be reached. Machines shows them so; run this command again to set them up.');
    expect(ran.said).not.toContain('it looks again each time this machine connects');
  });

  it('forgets the failure once running the command again sets them up', async () => {
    const world = machine({ tailscale: { installed: true }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'] });
    await join(world, ['--yes', '--no-cluster', 'first-code'], {}, {}, async () => { throw new Error('the ACP registry could not be reached'); });
    expect(JSON.parse(world.files.get(SETTINGS)!)).toHaveProperty('agentsNotSetUp');
    const again = await join(world, ['--yes', '--no-cluster', 'second-code']);
    expect(again.code, again.said).toBe(0);
    expect(JSON.parse(world.files.get(SETTINGS)!)).not.toHaveProperty('agentsNotSetUp');
  });
});

describe('following root putting Koala on the machine it joined', () => {
  const AT = '2026-11-18T10:00:00.000Z';
  const install = (state: string, more: Record<string, string> = {}) => ({ id: 'install-1', machineId: 'device-1', state, at: AT, ...more });
  const event = (body: unknown, kind?: string): string => `${kind ? `event: ${kind}\n` : ''}data: ${JSON.stringify(body)}\n\n`;
  const CHART = 'Installing Koala\'s chart';
  const streamed = (...parts: Array<string | Error>) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) {
        if (part instanceof Error) {
          controller.error(part);
          return;
        }
        controller.enqueue(new TextEncoder().encode(part));
      }
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const linux = (following: WorldOptions['following']) => machine({ files: { '/etc/os-release': UBUNTU }, executables: ['/usr/bin/systemctl', '/usr/bin/journalctl'], ...(following ? { following } : {}) });
  const lastLine = (said: string): string => said.trimEnd().split('\n').at(-1)!.trim();

  it('prints each stage and line root records, with the machine\'s own token, ending when Koala is ready', async () => {
    const world = linux(() => streamed(
      ': beat\n\n',
      event({ install: install('asked') }),
      event({ install: install('installing', { stage: 'chart', title: CHART, line: 'waiting for deployment/koala' }) }),
      event({ install: install('installing', { stage: 'chart', title: CHART, line: 'deployment/koala is 1 of 1 ready' }) }),
      event({ install: install('ready', { stage: 'koala', title: 'Koala' }), url: 'https://bobby.koala.app' }),
    ));
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.follows).toEqual(['Bearer token-for-device-1']);
    const after = ran.said.slice(ran.said.indexOf('Putting Koala on this machine'));
    expect(after.split('\n').map((line) => line.trim()).filter(Boolean)).toEqual([
      'Putting Koala on this machine',
      CHART,
      'waiting for deployment/koala',
      'deployment/koala is 1 of 1 ready',
      'Koala is ready at https://bobby.koala.app',
    ]);
    expect(ran.said).not.toContain('This machine shows on Machines in a moment');
  });

  it('ends with the stage it stopped at and why, failing, when the install failed', async () => {
    const world = linux(() => streamed(
      event({ install: install('installing', { stage: 'chart', title: CHART }) }),
      event({ install: install('failed', { stage: 'chart', title: CHART, why: 'the image could not be pulled' }) }),
    ));
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(lastLine(ran.said)).toBe(`Putting Koala on this machine stopped at ${CHART}: the image could not be pulled`);
  });

  it('fails saying why when root would not put Koala on the machine', async () => {
    const world = linux(() => streamed(event({ why: 'your Koala is on laptop; moving it is a step of its own' }, 'stopped')));
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(lastLine(ran.said)).toBe('your Koala is on laptop; moving it is a step of its own');
  });

  it('follows again when the connection drops, printing nothing twice, until the install ends', async () => {
    const waiting = event({ install: install('installing', { stage: 'chart', title: CHART, line: 'waiting for deployment/koala' }) });
    const world = linux((followed) => {
      if (followed === 1) return streamed(waiting, new Error('other side closed'));
      if (followed === 2) return new Response('root is restarting', { status: 503 });
      return streamed(waiting, event({ install: install('ready', { stage: 'koala', title: 'Koala' }), url: 'https://bobby.koala.app' }));
    });
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.follows).toHaveLength(3);
    expect(ran.said.match(/waiting for deployment\/koala/g)).toHaveLength(1);
    expect(ran.said).toContain('The connection to root dropped (other side closed); following again');
    expect(lastLine(ran.said)).toBe('Koala is ready at https://bobby.koala.app');
  });

  it('stops only the watching on Ctrl-C, saying putting Koala on the machine carries on', async () => {
    let interrupt = (): void => undefined;
    let released = false;
    const world = linux((_followed, signal) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(event({ install: install('installing', { stage: 'chart', title: CHART }) })));
        signal?.addEventListener('abort', () => { controller.error(signal.reason); });
        setImmediate(() => { interrupt(); });
      },
    }), { status: 200 }));
    const ran = await join(world, ['--yes', 'the-code'], {}, { onInterrupt: (stop) => { interrupt = stop; return () => { released = true; }; } });
    expect(ran.code).toBe(130);
    expect(lastLine(ran.said)).toBe('Putting Koala on this machine carries on; Machines shows it');
    expect(released).toBe(true);
  });

  it('ends as before when the join asked for no Koala', async () => {
    const world = linux(undefined);
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(0);
    expect(world.follows).toEqual(['Bearer token-for-device-1']);
    expect(ran.said).not.toContain('Putting Koala on this machine');
    expect(ran.said).toContain('This machine shows on Machines in a moment');
  });

  it('fails saying what root answered when it will not let the machine follow', async () => {
    const world = linux(() => new Response('this machine is not one of Koala\'s: run the command from Machines again', { status: 401 }));
    const ran = await join(world, ['--yes', 'the-code']);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('root would not say how putting Koala on this machine goes (401): this machine is not one of Koala\'s: run the command from Machines again');
  });

  it('follows nothing when the service was not set up, since nothing runs to put Koala there', async () => {
    const world = linux(() => { throw new Error('followed with no service'); });
    const ran = await join(world, ['--yes', '--no-service', 'the-code']);
    expect(ran.code, ran.said).toBe(0);
    expect(world.follows).toEqual([]);
  });
});
