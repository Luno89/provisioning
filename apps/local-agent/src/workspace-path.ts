import { constants } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { ScopeError } from '@koala/engine-core';
import { hiddenByPerson, hiddenSaid, personHides, realOf as folderAt } from './home-reach.js';

const isInside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(`${root}${path.sep}`);

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

async function realOf(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch (err) {
    if (!missing(err)) throw err;
  }
  let link: string | undefined;
  try {
    link = (await fs.lstat(target)).isSymbolicLink() ? await fs.readlink(target) : undefined;
  } catch (err) {
    if (!missing(err)) throw err;
  }
  if (link !== undefined) return realOf(path.resolve(path.dirname(target), link));
  const parent = path.dirname(target);
  if (parent === target) return target;
  return path.join(await realOf(parent), path.basename(target));
}

export async function containedPath(root: string, target: string, shown: string): Promise<string> {
  const realRoot = await fs.realpath(root);
  const real = await realOf(target);
  if (!isInside(realRoot, real)) {
    throw new ScopeError(`"${shown}" goes through a link that leads outside the workspace, so it is refused`);
  }
  return real;
}

export function notHidden(real: string, shown: string, hides: readonly string[]): string {
  const hidden = hiddenByPerson(real, { home: os.homedir(), hides });
  if (hidden !== undefined) throw new ScopeError(`"${shown}" ${hiddenSaid(hidden)}, so it is refused`);
  return real;
}

export function holdsNoneHidden(real: string, shown: string, hides: readonly string[]): string {
  const held = personHides({ home: os.homedir(), hides }).find((folder) => isInside(real, folderAt(folder)));
  if (held !== undefined) throw new ScopeError(`"${shown}" holds ${held}, which you hid on this machine in My Machines, so it is not deleted`);
  return notHidden(real, shown, hides);
}

export async function folderInside(root: string, asked: string): Promise<string | undefined> {
  const folder = path.resolve(root, asked);
  if (!isInside(path.resolve(root), folder)) return undefined;
  await fs.mkdir(root, { recursive: true });
  try {
    await containedPath(root, folder, asked);
  } catch (err) {
    if (err instanceof ScopeError) return undefined;
    throw err;
  }
  await fs.mkdir(folder, { recursive: true });
  return folder;
}

export async function removablePath(root: string, target: string, shown: string): Promise<string> {
  if (path.resolve(target) === path.resolve(root)) {
    throw new ScopeError(`"${shown}" is the workspace itself, which is never deleted`);
  }
  const realRoot = await fs.realpath(root);
  const real = path.join(await containedPath(root, path.dirname(target), shown), path.basename(target));
  const [first] = path.relative(realRoot, real).split(path.sep);
  if (first === '.git') {
    throw new ScopeError(`"${shown}" is the workspace's git history, which is never deleted`);
  }
  return real;
}

async function openedAt(file: fs.FileHandle, real: string): Promise<void> {
  if (process.platform !== 'linux') return;
  if (await fs.readlink(`/proc/self/fd/${file.fd}`) !== real) throw new ScopeError(`"${real}" moved while Koala was opening it, so it is refused`);
}

export async function readContained(real: string): Promise<string> {
  const file = await fs.open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await openedAt(file, real);
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

export async function writeContained(real: string, content: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(real), { recursive: true });
  const file = await fs.open(real, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW);
  try {
    await openedAt(file, real);
    await file.truncate(0);
    await file.writeFile(content);
  } finally {
    await file.close();
  }
}
