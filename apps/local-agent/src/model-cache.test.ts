import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listCachedModels, machineCacheOwner, removeCachedModel } from './model-cache.js';

const dirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'koala-model-cache-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('listCachedModels', () => {
  it('returns an empty list when the cache root does not exist yet', async () => {
    const root = path.join(await makeTempDir(), 'missing-rancher');
    expect(await listCachedModels(root)).toEqual({ ok: true, models: [] });
  });

  it('lists complete and partial models with recursive byte sizes across model caches, ignoring k3s and symlinks', async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, 'k3s', 'should-never-appear'), { recursive: true });
    await writeFile(path.join(root, 'k3s', 'should-never-appear', 'data.bin'), Buffer.alloc(1024));

    const vllmBig = path.join(root, 'vllm-model-cache', 'amd-qwen3-8-27b');
    await mkdir(path.join(vllmBig, 'nested'), { recursive: true });
    await writeFile(path.join(vllmBig, 'config.json'), '{}');
    await writeFile(path.join(vllmBig, 'nested', 'weights.safetensors'), Buffer.alloc(500));
    await writeFile(`${vllmBig}.complete`, '');
    await writeFile(`${vllmBig}.listing`, '[]');

    const vllmPartial = path.join(root, 'vllm-model-cache', 'acme-downloading');
    await mkdir(vllmPartial, { recursive: true });
    await writeFile(path.join(vllmPartial, 'weights.part'), Buffer.alloc(120));

    const tabbyModel = path.join(root, 'tabbyapi-model-cache', 'exl2-llama');
    await mkdir(tabbyModel, { recursive: true });
    await writeFile(path.join(tabbyModel, 'model.safetensors'), Buffer.alloc(300));
    await writeFile(`${tabbyModel}.complete`, '');

    const radianceModel = path.join(root, 'radiance-model-cache', 'gguf-mistral');
    await mkdir(radianceModel, { recursive: true });
    await writeFile(path.join(radianceModel, 'model.gguf'), Buffer.alloc(200));
    await writeFile(`${radianceModel}.complete`, '');

    const customModel = path.join(root, 'my-custom-cache', 'custom-qwen');
    await mkdir(customModel, { recursive: true });
    await writeFile(path.join(customModel, 'weights.bin'), Buffer.alloc(50));

    const outside = await makeTempDir();
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    await symlink(outside, path.join(root, 'vllm-model-cache', 'linked-escape'));

    const result = await listCachedModels(root, ['my-custom-cache']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models.map((m) => ({
      cache: m.cache,
      folder: m.folder,
      sizeBytes: m.sizeBytes,
      complete: m.complete,
    }))).toEqual([
      { cache: 'vllm-model-cache', folder: 'amd-qwen3-8-27b', sizeBytes: 504, complete: true },
      { cache: 'tabbyapi-model-cache', folder: 'exl2-llama', sizeBytes: 300, complete: true },
      { cache: 'radiance-model-cache', folder: 'gguf-mistral', sizeBytes: 200, complete: true },
      { cache: 'vllm-model-cache', folder: 'acme-downloading', sizeBytes: 120, complete: false },
      { cache: 'my-custom-cache', folder: 'custom-qwen', sizeBytes: 50, complete: false },
    ]);
    expect(result.models.every((m) => typeof m.modifiedAt === 'string' && !Number.isNaN(Date.parse(m.modifiedAt)))).toBe(true);
  });

  it('says which model each folder holds from what its download wrote down, and says nothing for one whose download wrote nothing', async () => {
    const root = await makeTempDir();
    const cache = path.join(root, 'tabbyapi-model-cache');
    for (const folder of ['turboderp-qwen-6-0bpw', 'from-before']) await mkdir(path.join(cache, folder), { recursive: true });
    await writeFile(path.join(cache, 'turboderp-qwen-6-0bpw.complete'), '{"repo": "turboderp/qwen", "revision": "6.0bpw"}');
    await writeFile(path.join(cache, 'from-before.complete'), '');

    const result = await listCachedModels(root);
    expect(result.ok && result.models.map((m) => [m.folder, m.complete, m.source])).toEqual([
      ['from-before', true, undefined],
      ['turboderp-qwen-6-0bpw', true, { repo: 'turboderp/qwen', revision: '6.0bpw' }],
    ]);
  });

  it('refuses invalid extra cache names rather than scanning arbitrary paths', async () => {
    const root = await makeTempDir();
    expect(await listCachedModels(root, ['../etc'])).toMatchObject({ ok: false });
    expect(await listCachedModels(root, ['k3s'])).toMatchObject({ ok: false });
  });

  it('reports an error instead of returning an empty list when the cache root or a cache directory cannot be read', async () => {
    const dir = await makeTempDir();
    const notADir = path.join(dir, 'cache-file');
    await writeFile(notADir, 'not a directory');
    const rootFailed = await listCachedModels(notADir);
    expect(rootFailed.ok).toBe(false);
    if (!rootFailed.ok) expect(rootFailed.error).toContain(`could not read model cache root ${notADir}`);

    const root = await makeTempDir();
    await writeFile(path.join(root, 'vllm-model-cache'), 'not a directory');
    const cacheFailed = await listCachedModels(root);
    expect(cacheFailed.ok).toBe(false);
    if (!cacheFailed.ok) expect(cacheFailed.error).toContain('could not read vllm-model-cache');
  });
});

describe('removeCachedModel', () => {
  it('deletes the target model folder and its .complete and .listing markers while keeping sibling models intact', async () => {
    const root = await makeTempDir();
    const target = path.join(root, 'vllm-model-cache', 'acme-tiny');
    const sibling = path.join(root, 'vllm-model-cache', 'acme-kept');
    await mkdir(target, { recursive: true });
    await mkdir(sibling, { recursive: true });
    await writeFile(path.join(target, 'weights.bin'), Buffer.alloc(64));
    await writeFile(`${target}.complete`, '');
    await writeFile(`${target}.listing`, '[]');
    await writeFile(path.join(sibling, 'weights.bin'), Buffer.alloc(32));
    await writeFile(`${sibling}.complete`, '');

    expect(await removeCachedModel(root, 'vllm-model-cache', 'acme-tiny')).toEqual({ ok: true, removed: true });

    const after = await listCachedModels(root);
    expect(after).toMatchObject({ ok: true, models: [{ cache: 'vllm-model-cache', folder: 'acme-kept', sizeBytes: 32, complete: true }] });
    expect(await removeCachedModel(root, 'vllm-model-cache', 'acme-tiny')).toEqual({
      ok: false,
      error: 'acme-tiny was not found in vllm-model-cache on this machine',
    });
  });

  it('refuses path traversal, k3s, marker names and symlinks', async () => {
    const root = await makeTempDir();
    const cacheDir = path.join(root, 'vllm-model-cache');
    await mkdir(cacheDir, { recursive: true });
    const outside = await makeTempDir();
    await symlink(outside, path.join(cacheDir, 'linked-model'));
    await writeFile(path.join(cacheDir, 'plain-file'), 'not-a-dir');

    expect(await removeCachedModel(root, '../etc', 'passwd')).toMatchObject({ ok: false });
    expect(await removeCachedModel(root, 'k3s', 'agent')).toMatchObject({ ok: false });
    expect(await removeCachedModel(root, 'vllm-model-cache', '../escape')).toMatchObject({ ok: false });
    expect(await removeCachedModel(root, 'vllm-model-cache', 'a/b')).toMatchObject({ ok: false });
    expect(await removeCachedModel(root, 'vllm-model-cache', 'acme.complete')).toMatchObject({ ok: false });
    expect(await removeCachedModel(root, 'vllm-model-cache', 'linked-model')).toEqual({
      ok: false,
      error: 'linked-model in vllm-model-cache is not a model folder',
    });
    expect(await removeCachedModel(root, 'vllm-model-cache', 'plain-file')).toEqual({
      ok: false,
      error: 'plain-file in vllm-model-cache is not a model folder',
    });
  });
});

describe('machineCacheOwner', () => {
  it('returns the process uid and gid on POSIX hosts and undefined when unavailable', () => {
    expect(machineCacheOwner({ getuid: () => 1000, getgid: () => 1001 })).toEqual({ uid: 1000, gid: 1001 });
    expect(machineCacheOwner({ getuid: () => 0, getgid: () => 0 })).toEqual({ uid: 0, gid: 0 });
    expect(machineCacheOwner({})).toBeUndefined();
    expect(machineCacheOwner({ getuid: () => 1000 })).toBeUndefined();
    const uid = process.getuid?.();
    const gid = process.getgid?.();
    expect(machineCacheOwner()).toEqual(uid !== undefined && gid !== undefined ? { uid, gid } : undefined);
  });
});
