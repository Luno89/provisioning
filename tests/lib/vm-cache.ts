import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { succeeded } from '@koala/engine-core/processes';
import { cachedDownload } from './cached-download.js';
import { locked } from './file-lock.js';
import { here } from './processes.js';
import type { VmImage } from './vm-images.js';

export const VM_CACHE = join(userInfo().homedir, '.cache', 'koala', 'vm');

const BASE = /^(root-base-[0-9a-f]+\.qcow2)(\.partial)?$/;

export function rootBaseKey(ours: readonly Buffer[], revisions: readonly string[]): string {
  const hash = createHash('sha256');
  for (const file of ours) hash.update(file);
  for (const revision of revisions) hash.update(`\0${revision}`);
  return hash.digest('hex').slice(0, 16);
}

export function rootBaseName(checkout: string, builtFrom: readonly string[], revisions: readonly string[]): string | undefined {
  const files = builtFrom.map((file) => join(checkout, file));
  if (!files.every((file) => existsSync(file))) return undefined;
  return `root-base-${rootBaseKey(files.map((file) => readFileSync(file)), revisions)}.qcow2`;
}

export function basesNoCheckoutWants(kept: readonly string[], checkouts: readonly string[], builtFrom: readonly string[], revisions: readonly string[]): string[] {
  const wanted = new Set(checkouts.map((checkout) => rootBaseName(checkout, builtFrom, revisions)));
  return kept.filter((file) => {
    const base = BASE.exec(file)?.[1];
    return base !== undefined && !wanted.has(base);
  });
}

export const checkoutsIn = (porcelain: string): string[] =>
  porcelain.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length));

const digestOf = async (file: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

const curled = async (url: string, to: string): Promise<void> => { await succeeded(here, { command: 'curl', args: ['-fL', '-o', to, url] }); };

export async function keptVmImage(image: VmImage, fetchTo: (url: string, to: string) => Promise<void> = curled, folder = VM_CACHE): Promise<string> {
  const target = join(folder, image.file);
  mkdirSync(folder, { recursive: true });
  return locked(`${target}.lock`, `the VM image ${image.file}`, () => cachedDownload(target, async (into) => {
    console.log(`  ⬇  Downloading ${image.file}, kept in ${folder}...`);
    await fetchTo(image.url, into);
    if (!image.sha256) return;
    const sha256 = await digestOf(into);
    if (sha256 !== image.sha256) throw new Error(`${image.file} has sha256 ${sha256}, not the pinned ${image.sha256}`);
  }));
}

export function removeBases(folder: string, bases: readonly string[]): void {
  for (const base of bases) rmSync(join(folder, base), { force: true });
}
