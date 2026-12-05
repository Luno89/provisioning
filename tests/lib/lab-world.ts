import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { k3sMirror, type K3sMirror } from './k3s-mirror.js';
import type { DisposableVm } from './disposable-vm.js';
import { buildAppImage } from './gate-runs.js';
import type { Side } from './handoff.js';
import { firstAccount, imageOnRoot, labSide, openRootToLan, sh, standUpRoot, type StoodUp } from './lab-root.js';
import { LAB_DOMAIN, imageTagOf } from './release-lab.js';
import { labFetch } from './lab-fetch.js';
import { signInWithPassword } from '../../apps/backend/src/accounts/services/sign-in/password-at-root.js';

const IMAGE_REPO = 'nowrinkles/app';

export async function firstGone(vms: readonly Pick<DisposableVm, 'gone'>[]): Promise<string | undefined> {
  for (const vm of vms) {
    const reason = await vm.gone();
    if (reason) return reason;
  }
  return undefined;
}

export interface LabWorld {
  stamp: string;
  work: string;
  k3s: K3sMirror;
  root: StoodUp;
  owner: { email: string; password: string; cookie: string };
  atRoot: Side;
  asOwner: Side;
  keep: (vm: DisposableVm) => void;
  vms: readonly DisposableVm[];
  gone: () => Promise<string | undefined>;
  headscale: (args: string) => Promise<string>;
  teardown: () => Promise<void>;
}

export async function labWorld(suite: string, repo: string, say: (line: string) => void): Promise<LabWorld> {
  const stamp = Date.now().toString(36);
  const vms: DisposableVm[] = [];
  const keep = (vm: DisposableVm) => { vms.push(vm); };
  const work = mkdtempSync(join(tmpdir(), `${suite}-`));
  let k3s: K3sMirror | undefined;
  const teardown = async () => {
    for (const vm of vms) await vm.destroy().catch(() => undefined);
    await k3s?.close();
    rmSync(work, { recursive: true, force: true });
  };
  try {
    k3s = await k3sMirror();
    const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const tag = imageTagOf(candidate);
    say(`the image is built at ${tag}`);
    await buildAppImage(repo, candidate, (line) => console.log(`  ${line}`));
    say('root: a disposable AlmaLinux 10 VM bootstrapped by the real bootstrap.sh in lab mode, its registry given the image and its API opened to the lab');
    const root = await standUpRoot(`${suite}-root-${stamp}`, { repo, commit: candidate, work, k3sUrl: k3s.url, keep });
    await imageOnRoot(root.vm, IMAGE_REPO, tag);
    await openRootToLan(root.vm);
    const atRoot = labSide(root.tlsPort, root.ca);
    const owner = { email: `${suite}-${stamp}@example.com`, password: randomBytes(18).toString('base64url') };
    const cookie = await firstAccount(atRoot, root.setupCode, owner,
      async () => (await signInWithPassword(`https://app.${LAB_DOMAIN}:${root.tlsPort}`, owner, labFetch(root.ca))).cookie);
    const asOwner: Side = (path, init = {}) => atRoot(path, { ...init, cookie: [cookie, init.cookie].filter(Boolean).join('; ') });
    return {
      stamp, work, k3s, root, owner: { ...owner, cookie }, atRoot, asOwner, keep, vms, teardown,
      gone: () => firstGone(vms),
      headscale: (args) => sh(root.vm, `sudo docker exec provisioning-headscale headscale ${args}`),
    };
  } catch (err) {
    await teardown();
    throw err;
  }
}
