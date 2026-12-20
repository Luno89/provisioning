import { constants } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import { ScopeError } from '@koala/engine-core';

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

export async function readContained(real: string): Promise<string> {
  const file = await fs.open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

export async function writeContained(real: string, content: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(real), { recursive: true });
  const file = await fs.open(real, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW);
  try {
    await file.writeFile(content);
  } finally {
    await file.close();
  }
}
