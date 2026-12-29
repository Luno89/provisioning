import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ignore } from '@koala/engine-core/failures';
import { nodeRunner } from '@koala/engine-core/node-processes';
import { ProcessNotStarted, SIGNALLED, type Followed, type Io, type Named, type ProcessResult, type ProcessRun, type Processes, type Streams } from '@koala/engine-core/processes';
import { CACHE_SETTINGS } from './home-places.js';
import { hiddenByPerson, hiddenPlaces, hiddenSaid, personHides, searchedFolders, writablePlaces } from './home-reach.js';
import { homeView, maskedIn, programsIn } from './home-view.js';
import { holdsMoreThanItself, isWithin, koalaFolders, programReach, ROOT_FOLDERS, SYSTEM_FOLDERS } from './program-reach.js';

export const BWRAP = '/usr/bin/bwrap';

export const NOT_INSTALLED = 'bubblewrap is not installed on this machine, and Koala starts nothing for an agent without it; My Machines says how to install it';

export interface Reach {
  workspace: string;
  within?: string | undefined;
  keeps?: readonly string[] | undefined;
  hides: readonly string[];
  over?: readonly { from: string; at: string }[] | undefined;
}

export interface Place {
  home: string;
  env: Named;
  childrenOf(pid: number): number[];
  signal(pid: number, signal: NodeJS.Signals): void;
}

export type Confined = (reach: Reach) => Processes & Streams;

const ETC = [
  'alternatives', 'bash.bashrc', 'bashrc', 'ca-certificates', 'ca-certificates.conf', 'crypto-policies', 'fonts', 'gai.conf', 'gitconfig', 'group', 'host.conf', 'hosts',
  'inputrc', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'locale.conf', 'localtime', 'mime.types', 'nsswitch.conf', 'os-release', 'passwd', 'pki/ca-trust', 'pki/tls', 'profile', 'profile.d',
  'protocols', 'resolv.conf', 'services', 'shells', 'ssl', 'terminfo', 'timezone',
];

const NEVER_A_WORKSPACE = ['/dev', '/etc', '/proc', '/run', '/sys', '/var/run'];

const NAMES_CERTIFICATES = ['SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'];
const NAMES_A_KEY = ['GOOGLE_APPLICATION_CREDENTIALS'];

const UNSIGNED = { 'commit.gpgSign': 'false', 'tag.gpgSign': 'false' };

const OWN_NAMESPACES = ['--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', '--die-with-parent', '--new-session', '--cap-drop', 'ALL'];

export const AS_MACHINE = { name: 'koala-machine', email: 'machine@koala.local' } as const;

const OWN_ENV: Named = {
  GIT_AUTHOR_NAME: AS_MACHINE.name,
  GIT_AUTHOR_EMAIL: AS_MACHINE.email,
  GIT_COMMITTER_NAME: AS_MACHINE.name,
  GIT_COMMITTER_EMAIL: AS_MACHINE.email,
};

const NEVER_PASSED: Named = { TMPDIR: '/tmp', XDG_RUNTIME_DIR: undefined, DBUS_SESSION_BUS_ADDRESS: undefined };

const rootFolder = (folder: string): string[] => {
  if (!existsSync(folder)) return [];
  return lstatSync(folder).isSymbolicLink() ? ['--symlink', readlinkSync(folder), folder] : ['--ro-bind', folder, folder];
};

export const systemArgs = (): string[] => [
  ...OWN_NAMESPACES,
  ...SYSTEM_FOLDERS.flatMap((folder) => ['--ro-bind-try', folder, folder]),
  ...ROOT_FOLDERS.flatMap(rootFolder),
  ...ETC.flatMap((name) => ['--ro-bind-try', `/etc/${name}`, `/etc/${name}`]),
  '--proc', '/proc',
  '--dev', '/dev',
  '--tmpfs', '/tmp',
];

function workspaceProblem({ workspace, within, hides }: Reach, home: string): string | undefined {
  if (!existsSync(workspace)) return `the workspace ${workspace} is not on this machine`;
  const real = realpathSync(workspace);
  if (within !== undefined && !isWithin(realpathSync(within), real)) return `the workspace ${workspace} leads out of ${within}`;
  const realHome = realpathSync(home);
  const tooMuch = holdsMoreThanItself(real, realHome) || koalaFolders(realHome).some((folder) => isWithin(folder, real)) || NEVER_A_WORKSPACE.some((folder) => isWithin(folder, real));
  if (tooMuch) return `${workspace} cannot be an agent's workspace: it holds more of this machine than the work itself`;
  const hidden = hiddenByPerson(workspace, { home, hides });
  return hidden === undefined ? undefined : `${workspace} ${hiddenSaid(hidden)}, so nothing is started there`;
}

const notStarted = (run: ProcessRun, why: string, code?: string): ProcessNotStarted => new ProcessNotStarted(run, Object.assign(new Error(why), code ? { code } : {}));

export function configured(env: Named, settings: Readonly<Record<string, string>>): Named {
  const count = Number(env['GIT_CONFIG_COUNT'] ?? '0');
  const added = Object.entries(settings).flatMap(([key, value], at): Array<[string, string]> => [[`GIT_CONFIG_KEY_${count + at}`, key], [`GIT_CONFIG_VALUE_${count + at}`, value]]);
  return { ...env, ...Object.fromEntries(added), GIT_CONFIG_COUNT: String(count + Object.keys(settings).length) };
}

const cacheSettings = (env: Named): Named => Object.fromEntries(CACHE_SETTINGS.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));

const namedIn = (env: Named, names: readonly string[]): string[] => names.flatMap((name) => env[name] || []);

function confinedRun(run: ProcessRun, reach: Reach, place: Place): ProcessRun {
  const { workspace, keeps = [], hides, over = [] } = reach;
  const { home } = place;
  const problem = workspaceProblem(reach, home);
  if (problem) throw notStarted(run, problem);
  const env: Named = { ...place.env, ...run.env };
  const asked = { home, env: place.env, hides };
  const secrets = hiddenPlaces(asked);
  const hidden = secrets.map(({ at }) => at);
  const program = programReach(run.command, run.args, { home, searched: env['PATH'], hidden });
  if (!program.command) throw notStarted(run, `spawn ${run.command} ENOENT`, 'ENOENT');
  const measured = env['NODE_V8_COVERAGE'];
  if (measured) mkdirSync(measured, { recursive: true });
  const view = homeView(asked, secrets);
  const reads = [...program.reads, ...namedIn(env, NAMES_CERTIFICATES), ...namedIn(run.env ?? {}, NAMES_A_KEY)].filter((read) => !view.sees(read));
  const bound = (folder: string): string[] => ['--bind', folder, view.placed(folder)];
  return {
    ...run,
    command: BWRAP,
    cwd: undefined,
    env: { ...OWN_ENV, ...cacheSettings(place.env), ...configured(run.env ?? {}, UNSIGNED), ...NEVER_PASSED },
    args: [
      ...systemArgs(),
      ...view.args,
      ...reads.flatMap((read) => ['--ro-bind-try', read, view.placed(read)]),
      ...program.links.filter(({ at }) => !view.sees(at)).flatMap(({ at, to }) => ['--symlink', to, view.linked(at)]),
      ...(measured ? bound(measured) : []),
      ...writablePlaces(asked, secrets).flatMap(bound),
      ...keeps.flatMap((keep) => [...bound(keep), ...maskedIn(keep, view, { home, hidden, keeps }), ...programsIn(keep, view, searchedFolders(env), home)]),
      ...bound(workspace),
      ...maskedIn(workspace, view, { home, hidden: personHides(asked), keeps }),
      ...over.flatMap(({ from, at }) => ['--ro-bind', from, path.join(view.placed(workspace), path.relative(workspace, at))]),
      '--chdir', run.cwd ?? workspace,
      '--remount-ro', '/',
      '--', program.command, ...run.args,
    ],
  };
}

const numberOf = (signal: NodeJS.Signals): number => os.constants.signals[signal];

function neverStarted(why: unknown): Followed {
  const refused = Promise.reject(why);
  refused.catch(ignore('the caller hears it through ended and exited'));
  return { pid: undefined, stop: () => undefined, exited: refused, ended: refused };
}

function startConfined(base: Streams, run: ProcessRun, reach: Reach, place: Place, io: Io | undefined): Followed {
  let inside: ProcessRun;
  try {
    inside = confinedRun(run, reach, place);
  } catch (err) {
    return neverStarted(err);
  }
  const outer = base.start(inside, { ...io, program: run.command });
  let asked: NodeJS.Signals | undefined;
  const said = <T extends Pick<ProcessResult, 'code' | 'signal'>>(result: T): T =>
    asked !== undefined && result.code === SIGNALLED + numberOf(asked) ? { ...result, code: SIGNALLED, signal: asked } : result;
  const missing = (err: unknown): never => { throw err instanceof ProcessNotStarted ? notStarted(run, err.code === 'ENOENT' ? NOT_INSTALLED : `bubblewrap could not start: ${err.reason}`) : err; };
  const exited = outer.exited.then(said, missing);
  exited.catch(ignore('a program that could not start rejects ended as well, which is where its caller hears it'));
  return {
    pid: outer.pid,
    exited,
    ended: outer.ended.then(said, missing),
    stop: (signal = 'SIGKILL') => {
      const [first] = signal === 'SIGKILL' || outer.pid === undefined ? [] : place.childrenOf(outer.pid);
      if (first === undefined) {
        outer.stop(signal);
        return;
      }
      asked = signal;
      place.signal(-first, signal);
    },
  };
}

const gone = (err: unknown): boolean => ['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '');

export const thisPlace = (): Place => ({
  home: os.homedir(),
  env: process.env,
  childrenOf: (pid) => {
    try {
      return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ').filter(Boolean).map(Number);
    } catch (err) {
      if (gone(err)) return [];
      throw err;
    }
  },
  signal: (pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch (err) {
      if (!gone(err)) throw err;
    }
  },
});

export const confinedOver = (base: Streams, place?: Place): Confined => (reach) => {
  const start = (run: ProcessRun, io?: Io): Followed => startConfined(base, run, reach, place ?? thisPlace(), io);
  return {
    start,
    run: (run, heard) => start(run, { heard }).ended,
    pipe: (run, input) => start(run, { input }).ended,
    follow: (run, onOutput) => start({ ...run, input: undefined }, { heard: { stdout: onOutput } }),
  };
};

export const confined: Confined = confinedOver(nodeRunner);
