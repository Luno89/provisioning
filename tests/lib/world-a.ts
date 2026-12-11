import { markFailing } from './failure-evidence.js';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachDisposableVm, type DisposableVm, type VmState } from './disposable-vm.js';
import { WORLD_A_VARIABLE } from './gates.js';
import { handOff, sessionFrom, signedInLanding, type Side } from './handoff.js';
import { labSide, ownersKoala, sh, type KoalaPlaced } from './lab-root.js';
import { asPerson, destroyEach, firstGone, headscaleOn, labWorld, letGoOf, ownerSignIn, type LabWorld, type Mailbox } from './lab-world.js';
import { LAB_DOMAIN } from './release-lab.js';
import { STOPS } from './run-live-signals.js';
import { startWorld } from '@koala/environments/testing';
import { readinessVerdict, type ReadinessVerdict } from '../../apps/backend/src/platform/lib/readiness.js';

const REPO = resolve(import.meta.dirname, '..', '..');
const KOALA_LAN = '10.77.0.2';
const RECORD_FILE = 'world-a.json';

export const WORLD_A_WATCH_MINUTES = 1;

export interface WorldKoala extends KoalaPlaced { name: string; bundle: string; backendEnv: string; headscaleUsers: string[] }

export interface WorldA extends LabWorld { mailbox: Mailbox; koala: WorldKoala; atKoala: Side }

export interface WorldRecord {
  holder: number;
  k3sUrl: string;
  root: { vm: VmState; tlsPort: number; lanPort: number; ca: string; setupCode: string };
  owner: { email: string; password: string };
  mailbox: { api: string };
  koala: { name: string; id: string; vm: VmState; joined: string; bundle: string; backendEnv: string; headscaleUsers: string[] };
}

const VM_FIELDS = { name: 'string', workDir: 'string', port: 'number', k3sApiPort: 'number', username: 'string', monitorPath: 'string' } as const;

const RECORD_FIELDS: Record<string, 'string' | 'number'> = {
  holder: 'number',
  k3sUrl: 'string',
  ...Object.fromEntries(Object.entries(VM_FIELDS).map(([field, type]) => [`root.vm.${field}`, type])),
  'root.tlsPort': 'number',
  'root.lanPort': 'number',
  'root.ca': 'string',
  'root.setupCode': 'string',
  'owner.email': 'string',
  'owner.password': 'string',
  'mailbox.api': 'string',
  'koala.name': 'string',
  'koala.id': 'string',
  ...Object.fromEntries(Object.entries(VM_FIELDS).map(([field, type]) => [`koala.vm.${field}`, type])),
  'koala.joined': 'string',
  'koala.bundle': 'string',
  'koala.backendEnv': 'string',
};

const at = (value: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((inside, key) => (inside !== null && typeof inside === 'object' ? (inside as Record<string, unknown>)[key] : undefined), value);

export function worldRecordFrom(text: string): WorldRecord {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch (err) {
    throw new Error(`world A's record cannot be read: ${(err as Error).message}`);
  }
  const missing = Object.entries(RECORD_FIELDS).filter(([path, type]) => typeof at(read, path) !== type).map(([path, type]) => `${path} (a ${type})`);
  const users = at(read, 'koala.headscaleUsers');
  if (!Array.isArray(users) || users.some((entry) => typeof entry !== 'string')) missing.push('koala.headscaleUsers (a string[])');
  if (missing.length) throw new Error(`world A's record lacks what a suite reaches the world by: ${missing.join(', ')}`);
  return read as WorldRecord;
}

export function recordOf(world: WorldA, holder: number): WorldRecord {
  const { vm: rootVm, tlsPort, lanPort, ca, setupCode } = world.root;
  const { name, id, vm, joined, bundle, backendEnv, headscaleUsers } = world.koala;
  return {
    holder,
    k3sUrl: world.k3s.url,
    root: { vm: rootVm.state, tlsPort, lanPort, ca, setupCode },
    owner: { email: world.owner.email, password: world.owner.password },
    mailbox: world.mailbox,
    koala: { name, id, vm: vm.state, joined, bundle, backendEnv, headscaleUsers },
  };
}

export type Look<T> = { seen: T } | { failed: string };

export interface WorldLooks {
  root: Look<ReadinessVerdict>;
  ownerSignIn: Look<true>;
  koala: Look<string>;
  koalaSignIn: Look<true>;
  apps: Look<string[]>;
  nested: Look<boolean>;
  benchEnabled: Look<boolean>;
  bundle: Look<string>;
  backendEnv: Look<string>;
  headscaleUsers: Look<string[]>;
  backupLeftovers: Look<string[]>;
}

export function worldProblems(looks: WorldLooks, built: { bundle: string; backendEnv: string; headscaleUsers: readonly string[] }): string[] {
  const problems: string[] = [];
  const either = <T>(look: Look<T>, failed: (why: string) => string, seen: (value: T) => string | undefined): void => {
    const problem = 'failed' in look ? failed(look.failed) : seen(look.seen);
    if (problem) problems.push(problem);
  };
  either(looks.root, (why) => `root's readiness cannot be read: ${why}`, (verdict) => (verdict.state === 'ready' ? undefined : `root is not ready: ${verdict.state === 'waiting' ? `it waits on ${verdict.on}` : verdict.reason}`));
  either(looks.ownerSignIn, (why) => `the owner cannot sign in at root: ${why}`, () => undefined);
  either(looks.koala, (why) => `the owner's Koala cannot be looked at: ${why}`, (status) => (status === 'ready' ? undefined : `the owner's Koala is ${status}, not ready`));
  either(looks.koalaSignIn, (why) => `the owner is not signed in to their Koala through root: ${why}`, () => undefined);
  either(looks.apps, (why) => `the owner's apps cannot be listed: ${why}`, (apps) => (apps.length ? `the owner's Koala still runs ${apps.join(', ')}` : undefined));
  either(looks.nested, (why) => `the owner's addresses cannot be read: ${why}`, (nested) => (nested ? 'the owner\'s Koala still gives its apps nested addresses' : undefined));
  either(looks.benchEnabled, (why) => `the owner's idle bench setting cannot be read: ${why}`, (enabled) => (enabled ? 'the owner\'s Koala has idle bench enabled' : undefined));
  either(looks.bundle, (why) => `the agent bundle the Koala serves cannot be read: ${why}`, (bundle) => (bundle === built.bundle ? undefined : `the owner's Koala serves the agent bundle ${bundle.slice(0, 12)}, not ${built.bundle.slice(0, 12)}, the one it served when world A was built`));
  either(looks.backendEnv, (why) => `instance-backend's env cannot be read: ${why}`, (env) => (env === built.backendEnv ? undefined : `instance-backend's env is ${env}, not ${built.backendEnv} as world A was built with`));
  either(looks.headscaleUsers, (why) => `root's Headscale users cannot be listed: ${why}`, (users) => {
    const extra = users.filter((name) => !built.headscaleUsers.includes(name));
    return extra.length ? `root's Headscale still holds extra users: ${extra.join(', ')}` : undefined;
  });
  either(looks.backupLeftovers, (why) => `root's backup folder cannot be checked: ${why}`, (files) => (files.length ? `root still holds test backup files: ${files.join(', ')}` : undefined));
  return problems;
}

const look = async <T>(seen: () => Promise<T>): Promise<Look<T>> => {
  try {
    return { seen: await seen() };
  } catch (err) {
    return { failed: err instanceof Error ? err.message : String(err) };
  }
};

const BACKEND_ENV = 'sudo k3s kubectl -n nowrinkles get deployment instance-backend -o jsonpath="{.spec.template.spec.containers[0].env}"';
const BACKUP_LEFTOVERS = 'sudo ls -d /var/lib/koala-backup/root-metrics-live /var/lib/koala-backup/metrics/backup.json 2>/dev/null || true';

const headscaleUsersOf = async (world: Pick<LabWorld, 'headscale'>): Promise<string[]> =>
  (JSON.parse(await world.headscale('users list -o json')) as Array<{ name: string }>).map((user) => user.name).sort();

async function looksOf(world: Omit<WorldA, 'koala'> & { koala: KoalaPlaced }): Promise<WorldLooks> {
  let koalaCookie: string | undefined;
  const koalaSignIn = await look(async () => {
    const { exchange } = await handOff(world.asOwner, world.atKoala, '/api/identity/go');
    koalaCookie = signedInLanding(exchange) ? sessionFrom(exchange.setCookies) : undefined;
    if (!koalaCookie) throw new Error(`the Koala answered ${exchange.status} ${exchange.body.slice(0, 200)}`);
    return true as const;
  });
  const onKoala = async (path: string): Promise<string> => {
    if (!koalaCookie) throw new Error('the owner is not signed in to their Koala');
    const answer = await world.atKoala(path, { cookie: koalaCookie });
    if (answer.status !== 200) throw new Error(`${path} answered ${answer.status} ${answer.body.slice(0, 200)}`);
    return answer.body;
  };
  return {
    root: await look(async () => { const answer = await world.atRoot('/api/ready'); return readinessVerdict(answer.status, answer.body); }),
    ownerSignIn: await look(async () => { await ownerSignIn(world.root, world.owner); return true as const; }),
    koala: await look(async () => {
      const found = (JSON.parse((await world.asOwner('/api/instances/mine')).body) as { instance: { status: string } | null }).instance;
      if (!found) throw new Error('root has no Koala for the owner');
      return found.status;
    }),
    koalaSignIn,
    apps: await look(async () => (JSON.parse(await onKoala('/api/deployments')) as Array<{ id: string; name?: string }>).map((app) => app.name ?? app.id)),
    nested: await look(async () => (JSON.parse(await onKoala('/api/instance-addresses')) as { nested?: boolean } | null)?.nested === true),
    benchEnabled: await look(async () => (JSON.parse(await onKoala('/api/evals/level2/bench')) as { settings?: { enabled?: boolean } }).settings?.enabled === true),
    bundle: await look(async () => (await onKoala('/api/machines/agent.tgz.sha256')).trim().split(/\s+/)[0] ?? ''),
    backendEnv: await look(async () => (await sh(world.koala.vm, BACKEND_ENV)).trim()),
    headscaleUsers: await look(() => headscaleUsersOf(world)),
    backupLeftovers: await look(async () => (await sh(world.root.vm, BACKUP_LEFTOVERS)).trim().split('\n').filter(Boolean)),
  };
}

export async function holdsForNext(world: WorldA, suite: string): Promise<void> {
  const problems = worldProblems(await looksOf(world), world.koala);
  if (problems.length) throw new Error(`${suite} leaves world A other than the next suite expects: ${problems.join('; ')}`);
}

export async function buildWorldA(repo: string, say: (line: string) => void): Promise<WorldA> {
  const lab = await labWorld('world-a', repo, say, { mailbox: true, backendEnv: { WATCH_UNREACHABLE_MINUTES: String(WORLD_A_WATCH_MINUTES) } });
  try {
    const name = `w${lab.stamp}`;
    const atKoala = labSide(lab.root.tlsPort, lab.root.ca, `${name}.${LAB_DOMAIN}`);
    say(`the owner adds a machine at root that puts their Koala, "${name}", on itself: it joins the mesh, installs k3s and helm, and its agent installs Koala there`);
    const placed = await ownersKoala(lab.root, lab.asOwner, atKoala, { name, label: `world-a-koala-${lab.stamp}`, address: KOALA_LAN, k3sUrl: lab.k3s.url, keep: lab.keep, gone: lab.gone });
    const { exchange } = await handOff(lab.asOwner, atKoala, '/api/identity/go');
    const koalaCookie = signedInLanding(exchange) ? sessionFrom(exchange.setCookies) : undefined;
    if (!koalaCookie) throw new Error(`world A could not sign in to its Koala to pause idle bench: ${exchange.status} ${exchange.body.slice(0, 200)}`);
    const paused = await atKoala('/api/evals/level2/bench', { method: 'PUT', cookie: koalaCookie, body: { enabled: false, idleMinutes: 15, fullEveryHours: 24 } });
    if (paused.status !== 200) throw new Error(`world A could not pause idle bench on its Koala: ${paused.status} ${paused.body.slice(0, 200)}`);
    const looks = await looksOf({ ...lab, atKoala, koala: placed });
    const built = {
      bundle: 'seen' in looks.bundle ? looks.bundle.seen : '',
      backendEnv: 'seen' in looks.backendEnv ? looks.backendEnv.seen : '',
      headscaleUsers: 'seen' in looks.headscaleUsers ? looks.headscaleUsers.seen : [],
    };
    const problems = worldProblems(looks, built);
    if (problems.length) throw new Error(`world A, once built, is not as its suites expect: ${problems.join('; ')}`);
    say(`world A is built: root ${lab.root.vm.state.name}, the owner's Koala "${name}" on ${placed.vm.state.name}, idle bench paused, serving the agent bundle ${built.bundle.slice(0, 12)}`);
    return { ...lab, atKoala, koala: { ...placed, name, ...built } };
  } catch (err) {
    await lab.teardown();
    throw err;
  }
}

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw err;
  }
};

async function attached(state: VmState): Promise<DisposableVm> {
  const vm = await attachDisposableVm(state);
  if (!vm) throw new Error(`world A's VM ${state.name} is not running`);
  return vm;
}

export interface AttachWorldOptions { mayDestroyKoala?: boolean }

export function guardedLetGo<V extends Pick<DisposableVm, 'destroy' | 'state'>>(
  vms: V[],
  protectedVms: ReadonlySet<V>,
): (vm: V) => Promise<void> {
  const release = letGoOf(vms);
  return async (vm: V) => {
    if (protectedVms.has(vm)) throw new Error(`refusing to destroy world A's shared VM ${vm.state.name}`);
    await release(vm);
  };
}

export async function attachWorldA(file: string, say: (line: string) => void, options: AttachWorldOptions = {}): Promise<WorldA> {
  const record = worldRecordFrom(readFileSync(file, 'utf8'));
  const holderGone = (): string | undefined => (running(record.holder) ? undefined : `world A's holder, process ${record.holder}, is gone, and with it the lab switch, the k3s mirror and the mailbox tunnel`);
  const gone = holderGone();
  if (gone) throw new Error(gone);
  const rootVm = await attached(record.root.vm);
  const koalaVm = await attached(record.koala.vm);
  const held = new Set<DisposableVm>([rootVm, koalaVm]);
  const protectedVms = new Set<DisposableVm>(options.mayDestroyKoala ? [rootVm] : [rootVm, koalaVm]);
  const vms: DisposableVm[] = [rootVm, koalaVm];
  const root = { ...record.root, vm: rootVm };
  const atRoot = labSide(root.tlsPort, root.ca);
  const cookie = await ownerSignIn(root, record.owner);
  const work = mkdtempSync(join(tmpdir(), 'world-a-'));
  say(`world A, held by process ${record.holder}: root ${rootVm.state.name}, the owner's Koala "${record.koala.name}" on ${koalaVm.state.name}`);
  return {
    stamp: Date.now().toString(36),
    work,
    k3s: { url: record.k3sUrl },
    root,
    owner: { ...record.owner, cookie },
    atRoot,
    asOwner: asPerson(atRoot, cookie),
    keep: (vm) => { vms.push(vm); },
    letGo: guardedLetGo(vms, protectedVms),
    vms,
    gone: async () => holderGone() ?? firstGone(vms),
    headscale: headscaleOn(rootVm),
    teardown: async () => {
      await destroyEach(vms.filter((vm) => !held.has(vm)));
      rmSync(work, { recursive: true, force: true });
    },
    mailbox: record.mailbox,
    atKoala: labSide(root.tlsPort, root.ca, `${record.koala.name}.${LAB_DOMAIN}`),
    koala: { ...record.koala, vm: koalaVm },
  };
}

export async function worldA(suite: string, repo: string, say: (line: string) => void, options: AttachWorldOptions = {}): Promise<WorldA> {
  const handed = process.env[WORLD_A_VARIABLE];
  if (handed) return attachWorldA(handed, say, options);
  say(`${suite} runs alone, so it builds world A itself, as the release builds it once for every suite that shares it`);
  return buildWorldA(repo, say);
}

async function hold(): Promise<void> {
  const removeRun = await startWorld({ containers: true });
  let world: WorldA | undefined;
  const end = async (code: number): Promise<never> => {
    await world?.teardown();
    await removeRun();
    process.exit(code);
  };
  for (const signal of STOPS) process.once(signal, () => { void end(130); });
  try {
    world = await buildWorldA(REPO, (line) => console.log(`\n▶ ${line}`));
    const file = join(world.work, RECORD_FILE);
    writeFileSync(`${file}.part`, JSON.stringify(recordOf(world, process.pid)), { mode: 0o600 });
    renameSync(`${file}.part`, file);
    console.log(`world A is recorded at ${file}`);
    await new Promise<void>((done) => { process.stdin.once('end', done).once('close', done).resume(); });
    console.log('world A is let go: its suites are done');
    await end(0);
  } catch (err) {
    console.error(err);
    markFailing();
    await end(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  hold().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
