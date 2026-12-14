import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { k3sMirror, type K3sMirror } from './k3s-mirror.js';
import type { DisposableVm } from './disposable-vm.js';
import { buildAppImage } from './app-image.js';
import type { Side } from './handoff.js';
import { firstAccount, imageOnRoot, labSide, openRootToLan, sh, standUpRoot, tunnelTo, type StoodUp, type Tunnel } from './lab-root.js';
import { LAB_DOMAIN, ROOT_REPO, imageTagOf } from './release-lab.js';
import { labFetch } from './lab-fetch.js';
import { signInWithPassword } from '../../apps/backend/src/accounts/services/sign-in/password-at-root.js';
import { sessionCookieOf, signUp } from './sign-up.js';
import { until, waiting } from './until.js';

const IMAGE_REPO = 'nowrinkles/app';

export async function firstGone(vms: readonly Pick<DisposableVm, 'gone'>[]): Promise<string | undefined> {
  for (const vm of vms) {
    const reason = await vm.gone();
    if (reason) return reason;
  }
  return undefined;
}

export const letGoOf = <V extends Pick<DisposableVm, 'destroy'>>(vms: V[]) => async (vm: V): Promise<void> => {
  const at = vms.indexOf(vm);
  if (at >= 0) vms.splice(at, 1);
  await vm.destroy();
};

interface Compose { services?: Record<string, { network_mode?: string; ports?: string[] }> }

interface Published { address: string; port: number }

function publishedFor(mailpit: Compose, container: number): Published {
  for (const line of Object.values(mailpit.services ?? {}).flatMap((service) => service.ports ?? [])) {
    const parts = String(line).split(':');
    if (Number(parts.at(-1)) !== container) continue;
    const bound = parts.length === 3 ? parts[0]! : '0.0.0.0';
    return { address: bound === '0.0.0.0' ? '127.0.0.1' : bound, port: Number(parts.at(-2)) };
  }
  throw new Error(`docker-compose.mailpit.yml publishes no host port for Mailpit's ${container}`);
}

export interface MailboxPlan { relayhost: string; api: Published }

export function mailboxOf(mailpitCompose: string, mailCompose: string): MailboxPlan {
  const mailpit = parse(mailpitCompose) as Compose;
  const smtp = publishedFor(mailpit, 1025);
  const api = publishedFor(mailpit, 8025);
  const onHost = Object.values((parse(mailCompose) as Compose).services ?? {}).every((service) => service.network_mode === 'host');
  if (!onHost) throw new Error(`the mail server is not on the host's network, so it does not reach Mailpit at ${smtp.address}:${smtp.port}`);
  return { relayhost: `[${smtp.address}]:${smtp.port}`, api };
}

export interface Mailbox { api: string }

export type LabRoot = Omit<StoodUp, 'vm' | 'commit'> & { vm: DisposableVm };

export interface LabWorld {
  stamp: string;
  work: string;
  k3s: Pick<K3sMirror, 'url'>;
  root: LabRoot;
  owner: { email: string; password: string; cookie: string };
  atRoot: Side;
  asOwner: Side;
  keep: (vm: DisposableVm) => void;
  letGo: (vm: DisposableVm) => Promise<void>;
  vms: readonly DisposableVm[];
  gone: () => Promise<string | undefined>;
  headscale: (args: string) => Promise<string>;
  teardown: () => Promise<void>;
}

export async function destroyEach(vms: readonly Pick<DisposableVm, 'destroy'>[]): Promise<void> {
  for (const vm of vms) await vm.destroy().catch(() => undefined);
}

export const ownerSignIn = async (root: Pick<LabRoot, 'tlsPort' | 'ca'>, owner: { email: string; password: string }): Promise<string> =>
  (await signInWithPassword(`https://app.${LAB_DOMAIN}:${root.tlsPort}`, owner, labFetch(root.ca))).cookie;

export const headscaleOn = (vm: DisposableVm) => (args: string): Promise<string> => sh(vm, `sudo docker exec provisioning-headscale headscale ${args}`);

export const asPerson = (atRoot: Side, cookie: string): Side => (path, init = {}) => atRoot(path, { ...init, cookie: [cookie, init.cookie].filter(Boolean).join('; ') });

export interface InvitedPerson { email: string; password: string; as: Side }

export async function invitedPerson(world: Pick<LabWorld, 'root' | 'atRoot' | 'asOwner'> & { mailbox: Mailbox }, label: string): Promise<InvitedPerson> {
  const invited = await world.asOwner('/api/admin/invites', { method: 'POST', body: {} });
  if (invited.status !== 201) throw new Error(`root gave the owner no invite: ${invited.status} ${invited.body}`);
  const email = `${label}-${randomBytes(4).toString('hex')}@example.com`;
  const password = randomBytes(18).toString('base64url');
  const registered = await signUp(`https://app.${LAB_DOMAIN}:${world.root.tlsPort}/api`, { email, password, inviteCode: (JSON.parse(invited.body) as { code: string }).code }, { production: true, mailpitApi: world.mailbox.api }, { send: labFetch(world.root.ca) });
  if (registered.status !== 200) throw new Error(`${email} could not sign up on root: ${registered.status} ${registered.error ?? ''}`);
  const cookie = sessionCookieOf(registered);
  if (!cookie) throw new Error('signing up on root set no session cookie');
  return { email, password, as: asPerson(world.atRoot, cookie) };
}

export interface LabWorldOptions { mailbox?: boolean; backendEnv?: Record<string, string> }

export async function labWorld(suite: string, repo: string, say: (line: string) => void, options?: LabWorldOptions & { mailbox?: false }): Promise<LabWorld>;
export async function labWorld(suite: string, repo: string, say: (line: string) => void, options: LabWorldOptions & { mailbox: true }): Promise<LabWorld & { mailbox: Mailbox }>;
export async function labWorld(suite: string, repo: string, say: (line: string) => void, options: LabWorldOptions = {}): Promise<LabWorld & { mailbox?: Mailbox }> {
  const stamp = Date.now().toString(36);
  const vms: DisposableVm[] = [];
  const keep = (vm: DisposableVm) => { vms.push(vm); };
  const work = mkdtempSync(join(tmpdir(), `${suite}-`));
  let k3s: K3sMirror | undefined;
  let tunnel: Tunnel | undefined;
  const teardown = async () => {
    tunnel?.close();
    await destroyEach(vms);
    await k3s?.close();
    rmSync(work, { recursive: true, force: true });
  };
  try {
    k3s = await k3sMirror();
    const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const atCandidate = (file: string) => execFileSync('git', ['show', `${candidate}:${file}`], { cwd: repo, encoding: 'utf8' });
    const mail = options.mailbox ? mailboxOf(atCandidate('docker-compose.mailpit.yml'), atCandidate('docker-compose.mail.yml')) : undefined;
    say('root: a disposable AlmaLinux 10 VM bootstrapped by the real bootstrap.sh in lab mode, its registry given the image and its API opened to the lab');
    const root = await standUpRoot(`${suite}-root-${stamp}`, { repo, commit: candidate, work, k3sUrl: k3s.url, keep, ...(mail ? { composeEnv: { MAIL_RELAYHOST: mail.relayhost } } : {}), ...(options.backendEnv ? { backendEnv: options.backendEnv } : {}) });
    let mailbox: Mailbox | undefined;
    if (mail) {
      say(`a mailbox: Mailpit from docker-compose.mailpit.yml on root, root's mail server relaying to it (MAIL_RELAYHOST=${mail.relayhost}), its API read through an ssh tunnel`);
      await sh(root.vm, `cd ${ROOT_REPO} && sudo docker compose -f docker-compose.mailpit.yml up -d --quiet-pull`);
      const opened = await tunnelTo(root.vm, mail.api.address, mail.api.port);
      tunnel = opened;
      const api = `http://127.0.0.1:${opened.port}`;
      await until('root\'s mailbox answering through the tunnel', async () => {
        const answer = await fetch(`${api}/api/v1/messages`).catch((err: unknown) => err as Error);
        return answer instanceof Response && answer.ok ? true : waiting(answer instanceof Response ? `it answered ${answer.status}` : answer.message);
      }, async () => opened.gone() ?? (await root.vm.gone()));
      mailbox = { api };
    }
    const tag = imageTagOf(root.commit);
    say(root.commit === candidate ? `the image is built at ${tag}` : `the image is built at ${tag}, the commit root's snapshot runs, which ${imageTagOf(candidate)} matches in every file root and the image read`);
    await buildAppImage(repo, root.commit, (line) => console.log(`  ${line}`));
    await imageOnRoot(root.vm, IMAGE_REPO, tag);
    await openRootToLan(root.vm);
    const atRoot = labSide(root.tlsPort, root.ca);
    const owner = { email: `${suite}-${stamp}@example.com`, password: randomBytes(18).toString('base64url') };
    const cookie = await firstAccount(atRoot, root.setupCode, owner, () => ownerSignIn(root, owner));
    const asOwner = asPerson(atRoot, cookie);
    return {
      stamp, work, k3s, root, owner: { ...owner, cookie }, atRoot, asOwner, keep, letGo: letGoOf(vms), vms, teardown, ...(mailbox ? { mailbox } : {}),
      gone: () => firstGone(vms),
      headscale: headscaleOn(root.vm),
    };
  } catch (err) {
    await teardown();
    throw err;
  }
}
