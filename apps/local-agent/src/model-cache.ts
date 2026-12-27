import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { CacheOwner } from '@koala/engine-core';
import {
  DEFAULT_MODEL_CACHES,
  modelSourceIn,
  validateCacheName,
  validateModelFolder,
  type DownloadedModel,
  type ModelRemoveAnswer,
  type ModelsListAnswer,
} from '@koala/engine-core/downloaded-models';

export interface ProcessIdentity {
  getuid?: (() => number) | undefined;
  getgid?: (() => number) | undefined;
}

export const machineCacheOwner = (proc: ProcessIdentity = process): CacheOwner | undefined => {
  const uid = proc.getuid?.();
  const gid = proc.getgid?.();
  return uid !== undefined && gid !== undefined ? { uid, gid } : undefined;
};

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function fileSizeIfPresent(filePath: string): Promise<number> {
  try {
    const stat = await lstat(filePath);
    return stat.isFile() ? stat.size : 0;
  } catch (err) {
    if (isMissing(err)) return 0;
    throw err;
  }
}

async function markerText(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw err;
  }
}

async function dirSizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await dirSizeBytes(entryPath);
    } else if (entry.isFile()) {
      const stat = await lstat(entryPath);
      total += stat.size;
    }
  }
  return total;
}

function containedTarget(parentDir: string, childName: string): string | undefined {
  const base = path.resolve(parentDir);
  const resolved = path.resolve(base, childName);
  const rel = path.relative(base, resolved);
  if (!rel || rel !== childName || rel.startsWith('..') || rel.includes(path.sep) || path.isAbsolute(rel)) {
    return undefined;
  }
  return resolved;
}

export async function listCachedModels(cacheRoot: string, extraCaches: readonly string[] = []): Promise<ModelsListAnswer> {
  const caches = new Set<string>(DEFAULT_MODEL_CACHES);
  for (const extra of extraCaches) {
    const problem = validateCacheName(extra);
    if (problem) return { ok: false, error: problem };
    caches.add(extra);
  }
  try {
    const rootEntries = await readdir(cacheRoot, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name.endsWith('-model-cache') && !validateCacheName(entry.name)) {
        caches.add(entry.name);
      }
    }
  } catch (err) {
    if (isMissing(err)) return { ok: true, models: [] };
    return { ok: false, error: `could not read model cache root ${cacheRoot}: ${errorText(err)}` };
  }

  const models: DownloadedModel[] = [];
  for (const cache of caches) {
    const cacheDir = containedTarget(cacheRoot, cache);
    if (!cacheDir) return { ok: false, error: `model cache ${cache} escapes the cache root` };
    let entries;
    try {
      entries = await readdir(cacheDir, { withFileTypes: true });
    } catch (err) {
      if (isMissing(err)) continue;
      return { ok: false, error: `could not read ${cache}: ${errorText(err)}` };
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (validateModelFolder(entry.name)) continue;
      const modelDir = containedTarget(cacheDir, entry.name);
      if (!modelDir) continue;
      try {
        const [stat, dirBytes, listingBytes, marker] = await Promise.all([
          lstat(modelDir),
          dirSizeBytes(modelDir),
          fileSizeIfPresent(`${modelDir}.listing`),
          markerText(`${modelDir}.complete`),
        ]);
        const source = marker === undefined ? undefined : modelSourceIn(marker);
        models.push({
          cache,
          folder: entry.name,
          sizeBytes: dirBytes + listingBytes,
          complete: marker !== undefined,
          modifiedAt: stat.mtime.toISOString(),
          ...(source ? { source } : {}),
        });
      } catch (err) {
        if (isMissing(err)) continue;
        return { ok: false, error: `could not inspect ${entry.name} in ${cache}: ${errorText(err)}` };
      }
    }
  }
  models.sort((a, b) => b.sizeBytes - a.sizeBytes || a.cache.localeCompare(b.cache) || a.folder.localeCompare(b.folder));
  return { ok: true, models };
}

export async function removeCachedModel(cacheRoot: string, cache: unknown, folder: unknown): Promise<ModelRemoveAnswer> {
  const cacheProblem = validateCacheName(cache);
  if (cacheProblem) return { ok: false, error: cacheProblem };
  const folderProblem = validateModelFolder(folder);
  if (folderProblem) return { ok: false, error: folderProblem };
  const cacheName = cache as string;
  const folderName = folder as string;
  const cacheDir = containedTarget(cacheRoot, cacheName);
  if (!cacheDir) return { ok: false, error: `model cache ${cacheName} escapes the cache root` };
  const target = containedTarget(cacheDir, folderName);
  if (!target) return { ok: false, error: `model folder ${folderName} escapes ${cacheName}` };

  let stat;
  try {
    stat = await lstat(target);
  } catch (err) {
    if (isMissing(err)) return { ok: false, error: `${folderName} was not found in ${cacheName} on this machine` };
    return { ok: false, error: `could not inspect ${folderName} in ${cacheName}: ${errorText(err)}` };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return { ok: false, error: `${folderName} in ${cacheName} is not a model folder` };
  }
  try {
    await rm(target, { recursive: true });
    await rm(`${target}.complete`, { force: true });
    await rm(`${target}.listing`, { force: true });
    return { ok: true, removed: true };
  } catch (err) {
    return { ok: false, error: `could not remove ${folderName} from ${cacheName}: ${errorText(err)}` };
  }
}
