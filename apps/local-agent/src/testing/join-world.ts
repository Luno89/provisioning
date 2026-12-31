import path from 'node:path';
import type { Command } from '@koala/provision';
import { fakeCommands, type Answer, type FakeCommands } from '@koala/provision/testing';
import { KOALA_INSTALL_FOLLOW_PATH } from '@koala/engine-core/koala-install';
import { BWRAP } from '../confinement.js';
import { USERNS_FILES } from '../confinement-problem.js';
import type { JoinHost } from '../join/host.js';
import { rootRegistration, type RootRegistration } from './root-registration.js';

export interface WorldOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  uid?: number;
  files?: Record<string, string>;
  executables?: string[];
  tailscale?: { server?: string; ip?: string; installed?: boolean; noAddress?: boolean; online?: boolean; operator?: string; keyRefused?: boolean; daemonFailed?: boolean };
  userSystemd?: boolean;
  refuse?: (command: Command) => Answer | undefined;
  root?: (body: Record<string, unknown>) => { status: number; body: unknown };
  downloads?: Record<string, string>;
  following?: (followed: number, signal: AbortSignal | undefined) => Response;
  pci?: string | false;
  path?: string;
  inotify?: { instances: number; watches: number };
  nvmDefault?: string | false;
  npmPrefix?: string;
  bubblewrap?: { installed?: string | false; offered?: string };
}

const APPARMOR_PROFILE_KEPT = '/usr/share/apparmor/extra-profiles/bwrap-userns-restrict';

export const INOTIFY_PROC = { instances: '/proc/sys/fs/inotify/max_user_instances', watches: '/proc/sys/fs/inotify/max_user_watches' } as const;

export const HOME = '/home/ada';
export const AGENT_DIR = `${HOME}/.local/share/koala/machine`;
export const NODE = `${HOME}/.local/share/koala/node-v22/bin/node`;
export const PATHS = ['/usr/local/bin', '/usr/bin', '/usr/sbin', '/bin'];

export interface World {
  host: JoinHost;
  commands: FakeCommands;
  files: Map<string, string>;
  executables: Set<string>;
  modes: Map<string, number>;
  joins: Record<string, unknown>[];
  agentRunningAtJoin: boolean[];
  follows: Array<string | undefined>;
  ran(): string[];
  sudo(): string[];
  service: { enabled: boolean; activeSince: number | undefined };
  mesh: { server: string | undefined; ip: string | undefined; online: boolean; operator: string | undefined };
  tick(): void;
  registration: RootRegistration;
  onPath(name: string, searched: string): string | undefined;
}

const argvOf = (command: Command): string => [command.command, ...(command.args ?? [])].join(' ');

export function joinWorld(options: WorldOptions = {}): World {
  const files = new Map<string, string>(Object.entries(options.files ?? {}));
  const executables = new Set<string>(options.executables ?? []);
  const modes = new Map<string, number>();
  const modified = new Map<string, number>();
  const joins: Record<string, unknown>[] = [];
  const agentRunningAtJoin: boolean[] = [];
  const follows: Array<string | undefined> = [];
  let clock = 1_000;
  const tick = () => { clock += 10; };
  const put = (file: string, content: string, executable = false) => {
    files.set(file, content);
    modified.set(file, clock * 1000);
    if (executable) executables.add(file);
  };
  const inotify = options.inotify ?? { instances: 128, watches: 8192 };
  if (!files.has(INOTIFY_PROC.instances)) files.set(INOTIFY_PROC.instances, `${inotify.instances}\n`);
  if (!files.has(INOTIFY_PROC.watches)) files.set(INOTIFY_PROC.watches, `${inotify.watches}\n`);
  for (const file of files.keys()) modified.set(file, clock * 1000);
  const mesh = { server: options.tailscale?.server, ip: options.tailscale?.ip, online: options.tailscale?.online ?? options.tailscale?.server !== undefined, operator: options.tailscale?.operator };
  if (options.tailscale?.installed === true) executables.add('/usr/bin/tailscale');
  if (options.pci !== false) executables.add('/usr/bin/lspci');
  const service = { enabled: false, activeSince: undefined as number | undefined };
  let scratches = 0;
  let passwordKept = false;
  let profileLoaded = false;
  const bubblewrap = options.bubblewrap?.installed ?? '0.11.0';
  if (bubblewrap) put(BWRAP, bubblewrap, true);

  const answer = (command: Command): Answer | undefined => {
    const refused = options.refuse?.(command);
    if (refused) return refused;
    const args = command.args ?? [];
    const at = (index: number): string => args[index] ?? '';
    switch (command.command) {
      case 'sudo': {
        const flags = args.slice(0, args.findIndex((arg) => !arg.startsWith('-')) === -1 ? args.length : args.findIndex((arg) => !arg.startsWith('-')));
        if (flags.includes('-v')) { passwordKept = true; return {}; }
        if (!flags.includes('-l')) return {};
        const asked = args.slice(flags.length).join(' ');
        const rule = files.get('/etc/sudoers.d/koala-k3s') ?? '';
        const nopasswdLine = rule.split(/\r?\n/).find((line) => line.includes('NOPASSWD:'));
        if (!nopasswdLine && !(passwordKept && !flags.includes('-k'))) return { code: 1, stderr: 'sudo: a password is required' };
        if (asked) return { stdout: `${asked}\n` };
        const entries = ['    (ALL : ALL) ALL', ...(nopasswdLine ? [`    (root) ${nopasswdLine.slice(nopasswdLine.indexOf('NOPASSWD:'))}`] : [])];
        return { stdout: `User ada may run the following commands on desk:\n${entries.join('\n')}\n` };
      }
      case 'test': return { code: files.has(at(1)) ? 0 : 1 };
      case 'cat': return files.has(at(0)) ? { stdout: files.get(at(0))! } : { code: 1, stderr: `cat: ${at(0)}: No such file or directory` };
      case 'install': {
        const plain = args.filter((arg) => arg !== '-D');
        const mode = plain[1]!;
        const [from, to] = plain.slice(2) as [string, string];
        if (from === '/dev/null') {
          put(to, '');
          return {};
        }
        if (!files.has(from)) return { code: 1, stderr: `install: cannot stat '${from}': No such file or directory` };
        put(to, files.get(from)!, /[1357]/.test(mode[0] ?? ''));
        modes.set(to, Number.parseInt(mode, 8));
        return {};
      }
      case 'tar': {
        const archive = files.get(at(1));
        if (archive === undefined) return { code: 2, stderr: 'tar: no such archive' };
        for (const [name, content] of Object.entries((JSON.parse(archive) as { files: Record<string, string> }).files)) put(path.join(at(3), name), content, true);
        return {};
      }
      case 'sysctl': {
        if (at(0) !== '-p' || !files.has(at(1))) return { code: 255, stderr: `sysctl: cannot open "${at(1)}": No such file or directory` };
        for (const line of files.get(at(1))!.split('\n')) {
          const set = /^(\S+) = (\d+)$/.exec(line);
          if (set) put(`/proc/sys/${set[1]!.replaceAll('.', '/')}`, `${set[2]}\n`);
        }
        return { stdout: files.get(at(1))! };
      }
      case 'sh':
        if (at(0) === '-c') {
          if (!files.has(`${at(3)}/nvm.sh`)) return { code: 2, stderr: `sh: 1: .: cannot open ${at(3)}/nvm.sh: No such file` };
          if (!options.nvmDefault) return { code: 1, stderr: 'N/A: version "default" is not yet installed.\n' };
          return { stdout: `${at(3)}/versions/node/${options.nvmDefault}/bin/node\n` };
        }
        put('/usr/local/bin/k3s-killall.sh', '#!/bin/sh\n', true);
        put('/usr/local/bin/k3s-uninstall.sh', '#!/bin/sh\n', true);
        put('/etc/systemd/system/k3s.service', `[Unit]\nDescription=k3s ${command.env?.INSTALL_K3S_VERSION ?? ''}\n`);
        return { stdout: '[INFO]  Skipping k3s download and verify\n[INFO]  systemd: Creating service file /etc/systemd/system/k3s.service\n' };
      case 'visudo': return { stdout: `${at(1)}: parsed OK\n` };
      case 'apt-get':
      case 'dnf':
        if (at(0) === 'install' && args.some((arg) => arg.startsWith('nvidia-container-toolkit'))) {
          put('/usr/bin/nvidia-cdi-hook', '', true);
          put('/usr/bin/nvidia-container-runtime', '', true);
        }
        if (at(0) === 'install' && args.includes('bubblewrap')) put(BWRAP, options.bubblewrap?.offered ?? '0.11.0', true);
        if (at(0) === 'install' && args.includes('apparmor-profiles')) put(APPARMOR_PROFILE_KEPT, 'profile bwrap /usr/bin/bwrap {}');
        return {};
      case BWRAP: {
        if (at(0) === '--version') return { stdout: `bubblewrap ${files.get(BWRAP)}\n` };
        const kept = files.get(USERNS_FILES.appArmor)?.trim() === '1' && !profileLoaded;
        return kept ? { code: 1, stderr: 'bwrap: setting up uid map: Permission denied' } : {};
      }
      case 'apparmor_parser':
        if (at(0) !== '-r' || !files.has(at(1))) return { code: 1, stderr: `File ${at(1)} not found, skipping...` };
        profileLoaded = true;
        return {};
      case 'loginctl': return {};
      case 'lspci': return options.pci === false || args.join(' ') !== '-vmmnnk' ? undefined : { stdout: options.pci ?? '' };
      case 'tailscale':
        if (at(0) === 'debug') return { stdout: JSON.stringify({ ControlURL: mesh.server ?? 'https://controlplane.tailscale.com', LoggedOut: mesh.server === undefined, WantRunning: mesh.server !== undefined, OperatorUser: mesh.operator ?? '', Config: { PrivateNodeKey: 'privkey:never-shown' } }) };
        if (at(0) === 'status') return { stdout: JSON.stringify({ BackendState: mesh.server === undefined || options.tailscale?.keyRefused ? 'NeedsLogin' : 'Running', Self: { Online: mesh.online } }) };
        if (['set', 'up', 'logout'].includes(at(0)) && !command.sudo && mesh.operator !== 'ada') return { code: 1, stderr: 'Access denied: prefs write access denied\n\nUse \'sudo tailscale ' + at(0) + '\'.' };
        if (at(0) === 'set' && at(1).startsWith('--operator=')) {
          mesh.operator = at(1).slice('--operator='.length);
          return {};
        }
        if (at(0) === 'ip') return mesh.ip ? { stdout: `${mesh.ip}\n` } : { code: 1, stderr: 'no current Tailscale IPs; state: NeedsLogin' };
        if (at(0) === 'up') {
          mesh.server = args.find((arg) => arg.startsWith('--login-server='))?.slice('--login-server='.length);
          mesh.ip = options.tailscale?.noAddress ? undefined : '100.64.0.7';
          mesh.online = !options.tailscale?.keyRefused;
          return {};
        }
        return { code: 1 };
      case 'systemctl': {
        const user = at(0) === '--user';
        const rest = user ? args.slice(1) : args;
        if (!user) {
          if (rest[0] !== 'is-failed') return {};
          return options.tailscale?.daemonFailed && rest[1] === 'tailscaled' ? { code: 0, stdout: 'failed\n' } : { code: 1, stdout: 'active\n' };
        }
        if (rest[0] === 'show-environment') return { code: options.userSystemd === false ? 1 : 0 };
        if (rest[0] === 'enable') service.enabled = true;
        if (rest[0] === 'restart') service.activeSince = clock;
        if (rest[0] === 'stop') service.activeSince = undefined;
        if (rest[0] === 'is-enabled') return { code: service.enabled ? 0 : 1, stdout: service.enabled ? 'enabled\n' : 'disabled\n' };
        if (rest[0] === 'show') {
          if (rest.includes('--timestamp=unix')) return { stderr: 'Invalid value for --timestamp: unix\n', code: 1 };
          const at = service.activeSince === undefined ? undefined : new Date(service.activeSince * 1000);
          const since = at ? `${at.toUTCString().slice(0, 3)} ${at.toISOString().slice(0, 10)} ${at.toISOString().slice(11, 19)} UTC` : '';
          return { stdout: `ActiveState=${service.activeSince === undefined ? 'inactive' : 'active'}\nActiveEnterTimestamp=${since}\n` };
        }
        return {};
      }
      default:
        if (command.command.endsWith('/npm') && executables.has(command.command) && args.join(' ') === 'prefix -g') return options.npmPrefix ? { stdout: `${options.npmPrefix}\n` } : { code: 1, stderr: 'npm ERR! no prefix' };
        if (command.command.endsWith('/helm')) return files.has(command.command) ? { stdout: files.get(command.command)! } : undefined;
        return undefined;
    }
  };
  const commands = fakeCommands(answer);
  const onPath = (name: string, searched: string): string | undefined => searched.split(':').filter(Boolean).map((dir) => path.join(dir, name)).find((file) => executables.has(file));

  const registration = rootRegistration();
  const fetcher = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const registering = await registration.answer(new Request(input, init));
    if (registering) return registering;
    if (String(input).endsWith(KOALA_INSTALL_FOLLOW_PATH)) {
      follows.push(new Headers(init?.headers).get('authorization') ?? undefined);
      return options.following?.(follows.length, init?.signal ?? undefined) ?? new Response(null, { status: 204 });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    joins.push(body);
    agentRunningAtJoin.push(service.activeSince !== undefined);
    const replied = options.root?.(body) ?? {
      status: 200,
      body: { env: { KOALA_ROOT_URL: 'https://root.test', KOALA_DEVICE_ID: `device-${joins.length}`, KOALA_REGISTRATION_TOKEN: registration.codeFor(`device-${joins.length}`), KOALA_ROOT_DIR: String(body.rootDir), MESH_LOGIN_SERVER: 'https://mesh.root.test', MESH_AUTH_KEY: 'hskey-the-mesh-key', KOALA_REGISTRY: 'registry.root.test:5000', KOALA_AGENT_SHA256: 'a'.repeat(64) } },
    };
    return new Response(typeof replied.body === 'string' ? replied.body : JSON.stringify(replied.body), { status: replied.status });
  }) as typeof fetch;

  const host: JoinHost = {
    platform: options.platform ?? 'linux',
    arch: options.arch ?? 'x64',
    uid: options.uid ?? 1000,
    user: 'ada',
    group: 'ada',
    home: HOME,
    hostname: 'desk',
    memoryKiB: 12243968,
    os: 'Linux x86_64',
    env: { PATH: options.path ?? PATHS.join(':'), HOME },
    at: (file) => file,
    read: async (file) => files.get(file),
    executable: async (file) => executables.has(file),
    readOwn: async (file) => files.get(file),
    ownExecutable: async (file) => executables.has(file),
    which: async (name) => onPath(name, options.path ?? PATHS.join(':')),
    modified: async (file) => modified.get(file),
    writeOwn: async (file, content, mode) => {
      put(file, content);
      modes.set(file, mode);
    },
    makeFolder: async (folder) => folder,
    scratch: async () => {
      scratches += 1;
      const dir = `/tmp/koala-join-${scratches}`;
      return { dir, remove: async () => { for (const file of [...files.keys()]) if (file.startsWith(`${dir}/`)) files.delete(file); } };
    },
    download: async (what, url, to) => {
      const content = options.downloads?.[url];
      if (content === undefined) throw new Error(`${what} could not be downloaded: ${url} answered 404`);
      if (content === 'tampered') throw new Error(`${what} from ${url} is not the one Koala pins (its sha256 differs); nothing was installed`);
      put(to, content);
    },
    follow: async (file, args, heard) => {
      if (file !== 'tailscale' || args.slice(0, 2).join(' ') !== 'debug watch-ipn') throw new Error(`${file} ${args.join(' ')} is not followed in this world`);
      if (options.tailscale?.daemonFailed) return { stop: () => undefined, ended: Promise.resolve({ code: 1, stderr: 'failed to connect to local tailscaled; it doesn\'t appear to be running' }) };
      const backend = mesh.server === undefined || options.tailscale?.keyRefused ? 'NeedsLogin' : 'Running';
      heard(`${JSON.stringify({ State: backend === 'Running' ? 6 : 2, InitialStatus: { BackendState: backend, Self: { TailscaleIPs: mesh.ip ? [mesh.ip] : null, Online: mesh.online } } }, null, '\t')}\n`);
      let stop = (): void => undefined;
      const ended = new Promise<{ code: number; stderr: string }>((resolve) => { stop = () => resolve({ code: 137, stderr: '' }); });
      return { stop, ended };
    },
    fetch: fetcher,
  };

  return {
    host,
    commands,
    files,
    executables,
    modes,
    joins,
    follows,
    ran: () => commands.ran.map(argvOf),
    sudo: () => commands.ran.filter((command) => command.sudo).map(argvOf),
    service,
    agentRunningAtJoin,
    mesh,
    tick,
    registration,
    onPath,
  };
}

export const archive = (entries: Record<string, string>): string => JSON.stringify({ files: entries });
