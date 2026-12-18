import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv, passedOn, PERSON_SESSION } from '@koala/engine-core/child-env';
import { ignore } from '@koala/engine-core/failures';
import { writePrivate } from '@koala/engine-core/files';
import { koalaHeldOf, koalaHereFile } from '@koala/engine-core/koala-here';
import { DEV, devKoalaValues, koalaReadinessOf, MY_KOALA_PATH, readEnvFile, readinessForRevision } from '../instances/index.js';
import { imageMirrorsOnThisComputer } from '../infrastructure/index.js';
import { signInWithPassword } from '../accounts/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const CHECKOUT = resolve(here, '../../../..');
const DATA = resolve(here, '../../data/dev');
const ROOT_API = `http://localhost:${DEV.rootApiPort}`;
const CONFIG = join(process.env.XDG_CONFIG_HOME || join(os.homedir(), '.config'), 'koala');
const say = (line: string) => console.log(`  ${line}`);
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const SERVICE = join(process.env.XDG_CONFIG_HOME || join(os.homedir(), '.config'), 'systemd', 'user', 'koala-machine.service');
const K3S_KUBECONFIG = '/etc/rancher/k3s/k3s.yaml';

export interface DevMachineLeft {
  machineRoot: unknown;
  service: boolean;
  k3s: boolean;
  koalaReady: boolean;
}

export const devMachineReady = (left: DevMachineLeft, rootUrl: string): boolean => left.machineRoot === rootUrl && left.service && left.k3s && left.koalaReady;

export interface JoinPlaces {
  machineFile: string;
  service: string;
  kubeconfig: string;
  koalaHere: string;
}

export const joinedAt = (places: JoinPlaces) => async (rootUrl: string): Promise<boolean> => {
  const config = await readFile(places.machineFile, 'utf8').then((text) => JSON.parse(text) as { rootUrl?: unknown }).catch(ignore('a computer with no machine file has not joined yet'));
  const service = (await access(places.service).then(() => true).catch(ignore('a computer whose join stopped before its service was installed has not finished joining'))) ?? false;
  const k3s = (await access(places.kubeconfig).then(() => true).catch(ignore('a computer whose join stopped before k3s was installed has not finished joining'))) ?? false;
  const held = await readFile(places.koalaHere, 'utf8').then(koalaHeldOf).catch(ignore('a computer whose agent never started putting Koala on it holds no Koala yet'));
  return devMachineReady({ machineRoot: config?.rootUrl, service, k3s, koalaReady: Boolean(held?.readyAt) }, rootUrl);
};

const joinedHere = joinedAt({ machineFile: join(CONFIG, 'machine.json'), service: SERVICE, kubeconfig: K3S_KUBECONFIG, koalaHere: koalaHereFile() });
const urlsOfDev = async (): Promise<Record<string, string> | undefined> => readFile(join(DATA, 'urls.env'), 'utf8').then(readEnvFile).catch(ignore('a dev stack with no urls written yet has not started, so nothing joined it'));

export interface RootAsked {
  rootApi: string;
  say: (line: string) => void;
  pause: (ms: number) => Promise<void>;
  revision?: number | undefined;
}

async function untilRootAnswers({ rootApi, pause }: RootAsked): Promise<void> {
  for (;;) {
    const ok = (await fetch(`${rootApi}/api/identity/keys`).then((answer) => answer.ok).catch(ignore('while root starts it refuses connections, which is what starting looks like; the loop asks again'))) ?? false;
    if (ok) return;
    await pause(1000);
  }
}

export interface DevOwner {
  rootApi: string;
  file: string;
  say: (line: string) => void;
  send: typeof fetch;
}

export async function devOwner(at: DevOwner, setupCode: string): Promise<string> {
  const post = (path: string, body: unknown) => at.send(`${at.rootApi}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let saved = await readFile(at.file, 'utf8').then((text) => JSON.parse(text) as { email: string; password: string }).catch(ignore('with no owner kept yet, dev makes one'));
  if (!saved) {
    saved = { email: DEV.ownerEmail, password: crypto.randomBytes(18).toString('base64url') };
    const made = await post('/auth/register', { email: saved.email, password: saved.password, inviteCode: setupCode });
    if (!made.ok) throw new Error(`the dev owner could not sign up on root: ${made.status} ${await made.text()}`);
    await writePrivate(at.file, JSON.stringify(saved));
    at.say(`you are ${saved.email} on root; the password is in ${at.file}`);
  }
  return (await signInWithPassword(at.rootApi, saved, at.send)).cookie;
}

const owner = devOwner.bind(undefined, { rootApi: ROOT_API, file: join(DATA, 'owner.json'), say, send: fetch });

export interface ThisComputer {
  rootApi: string;
  config: string;
  folder: string;
  say: (line: string) => void;
  imageMirrors?: Record<string, string>;
}

const mirrorArgs = (mirrors: Record<string, string> = {}): string =>
  Object.entries(mirrors).map(([registry, endpoint]) => ` --image-mirror "${registry}=${endpoint}"`).join('');

export async function joinThisComputer(cookie: string, instanceWeb: string, here: ThisComputer): Promise<void> {
  await mkdir(here.config, { recursive: true });
  await writeFile(join(here.config, 'koala-values.yaml'), devKoalaValues(CHECKOUT, instanceWeb));
  const made = await fetch(`${here.rootApi}/api/my-machines/join-code`, { method: 'POST', headers: { 'content-type': 'application/json', Cookie: cookie }, body: JSON.stringify({ koalaName: DEV.instanceName }) });
  if (!made.ok) throw new Error(`root gave no machine command: ${made.status} ${await made.text()}`);
  const { command } = await made.json() as { command: string };
  here.say('this computer joins your account as a machine, as anyone\'s does; it asks for sudo for Tailscale and k3s');
  const code = await new Promise<number>((done) => spawn('sh', ['-c', `${command} --folder "${here.folder}"${mirrorArgs(here.imageMirrors)}`], { stdio: 'inherit', env: childEnv(passedOn(PERSON_SESSION)) }).on('exit', (exit) => done(exit ?? 1)));
  if (code !== 0) throw new Error(`the machine command stopped (${code})`);
}

export async function untilKoalaReady(cookie: string, asked: RootAsked): Promise<void> {
  const { rootApi, say, pause } = asked;
  let told = '';
  for (;;) {
    const answer = await fetch(`${rootApi}${MY_KOALA_PATH}`, { headers: { Cookie: cookie } }).catch(ignore('root refusing connections is root restarting under its watcher; the loop waits for it to answer again'));
    if (!answer) {
      say('root stopped answering (its watcher restarts it when its code changes); waiting for it');
      await untilRootAnswers(asked);
      continue;
    }
    const raw = koalaReadinessOf(await answer.json());
    const koala = asked.revision === undefined ? raw : readinessForRevision(raw, asked.revision);
    if (koala.line !== told) say(`your Koala is ${koala.line}`);
    told = koala.line;
    if (koala.state === 'ready') return;
    if (koala.state === 'failed') throw new Error(`putting Koala on this computer failed: ${koala.detail}`);
    await pause(2000);
  }
}

export function revisionArgOf(argv: readonly string[]): number | undefined {
  const at = argv.indexOf('--revision');
  if (at === -1) return undefined;
  const raw = argv[at + 1];
  const revision = Number(raw);
  if (!raw || !Number.isInteger(revision) || revision < 1) throw new Error(`--revision is the chart revision to wait for, a whole number from 1: ${raw ?? 'missing'}`);
  return revision;
}

export interface DevMachineDeps {
  data: string;
  config: string;
  folder: string;
  root: RootAsked;
  owner: (setupCode: string) => Promise<string>;
  joined: (rootUrl: string) => Promise<boolean>;
  join: (cookie: string, instanceWeb: string, here: ThisComputer) => Promise<void>;
  imageMirrors?: Record<string, string> | undefined;
}

const DEV_ROOT: RootAsked = { rootApi: ROOT_API, say, pause };

export async function devMachine(argv: readonly string[], deps: DevMachineDeps): Promise<void> {
  const revision = revisionArgOf(argv);
  const root = readEnvFile(await readFile(join(deps.data, 'root.env'), 'utf8'));
  const urls = readEnvFile(await readFile(join(deps.data, 'urls.env'), 'utf8'));
  await untilRootAnswers(deps.root);
  const cookie = await deps.owner(root.ADMIN_SETUP_CODE!);
  if (!await deps.joined(urls.ROOT_WEB!)) await deps.join(cookie, urls.INSTANCE_WEB!, { rootApi: deps.root.rootApi, config: deps.config, folder: deps.folder, say: deps.root.say, ...(deps.imageMirrors ? { imageMirrors: deps.imageMirrors } : {}) });
  await untilKoalaReady(cookie, revision === undefined ? deps.root : { ...deps.root, revision });
  deps.root.say(`your Koala runs on this computer: ${urls.INSTANCE_WEB}`);
}

async function joinedAlready(): Promise<void> {
  const urls = await urlsOfDev();
  process.exit(urls?.ROOT_WEB && await joinedHere(urls.ROOT_WEB) ? 0 : 1);
}

export function reportDevFailure(err: unknown, sayError: (line: string) => void = console.error, exit: (code: number) => void = process.exit): void {
  sayError(`dev: ${(err as Error).message}`);
  exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const run = process.argv[2] === 'joined'
    ? joinedAlready()
    : devMachine(process.argv.slice(2), { data: DATA, config: CONFIG, folder: join(os.homedir(), 'koala'), root: DEV_ROOT, owner, joined: joinedHere, join: joinThisComputer, imageMirrors: imageMirrorsOnThisComputer() });
  void run.catch(reportDevFailure);
}
