import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelSourceIn } from '@koala/engine-core/downloaded-models';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeProcesses } from '../../platform/index.js';
import { loopbackServers } from '../../platform/testing/loopback-server.js';
import { DOWNLOAD_SCRIPT, downloadReportsIn, judgedDownload, type DownloadReport } from './model-download-job.js';
import { reportedIn } from './python-reach.js';

const TREE = JSON.stringify([{ type: 'file', path: 'config.json', size: 2 }, { type: 'file', path: 'weights.bin', size: 5 }]);
const NESTED_TREE = JSON.stringify([{ type: 'file', path: 'config.json', size: 2 }, { type: 'file', path: 'nested/weights.bin', size: 5 }]);
const made: string[] = [];
const loopback = loopbackServers();

afterEach(async () => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const COMMIT = 'c0ffee';

const huggingFace = (weights: (res: http.ServerResponse) => void, tree = TREE): Promise<string> => loopback.serve((req, res) => {
  if (req.url === '/api/models/acme/tiny/revision/main') { res.end(JSON.stringify({ sha: COMMIT })); return; }
  if (req.url?.startsWith('/api/models/acme/tiny/tree/main') || req.url?.startsWith(`/api/models/acme/tiny/tree/${COMMIT}`)) { res.end(tree); return; }
  if (req.url === '/acme/tiny/resolve/main/config.json' || req.url === `/acme/tiny/resolve/${COMMIT}/config.json`) { res.end('{}'); return; }
  if (req.url === `/acme/tiny/resolve/${COMMIT}/weights.bin` || req.url === `/acme/tiny/resolve/${COMMIT}/nested/weights.bin`) { weights(res); return; }
  if (req.url === '/acme/tiny/resolve/main/weights.bin') { res.end('hello, a commit later'); return; }
  res.statusCode = 404;
  res.end();
});

const whole = (res: http.ServerResponse) => res.end('hello');
const cutShort = (res: http.ServerResponse) => {
  res.writeHead(200, { 'content-length': '5' });
  res.write('hel', () => res.socket?.end());
};

const cache = () => {
  const folder = mkdtempSync(join(tmpdir(), 'koala-model-cache-'));
  made.push(folder);
  return folder;
};

const downloaded = async (endpoint: string, root: string, heard?: (chunk: string) => void, extraEnv: Record<string, string> = {}) => {
  const ran = await nodeProcesses.run({ command: 'python3', args: ['-c', DOWNLOAD_SCRIPT], env: { HF_ENDPOINT: endpoint, REPO: 'acme/tiny', REVISION: '', FOLDER: 'acme-tiny', CACHE: root, ...extraEnv } }, heard ? { stdout: heard } : undefined);
  return { ...ran, reported: reportedIn(ran.stdout) };
};

const CHOWN_SPY = `
import json as _spy_json, os as _spy_os, sys as _spy_sys
_spy_state = _spy_os.environ['SPY_STATE']
_spy_owners = {}
if _spy_os.path.exists(_spy_state):
    _spy_owners = _spy_json.loads(open(_spy_state).read())
_real_lstat = _spy_os.lstat
class _SpyStat:
    def __init__(self, real, uid, gid):
        self._real = real
        self.st_uid = uid
        self.st_gid = gid
    def __getattr__(self, name):
        return getattr(self._real, name)
def _spy_lstat(path, *args, **kwargs):
    st = _real_lstat(path, *args, **kwargs)
    key = _spy_os.fspath(path)
    uid, gid = _spy_owners.get(key, [0, 0])
    return _SpyStat(st, uid, gid)
def _spy_lchown(path, uid, gid):
    _real_lstat(path)
    _spy_owners[_spy_os.fspath(path)] = [uid, gid]
    with open(_spy_state, 'w') as fh:
        fh.write(_spy_json.dumps(_spy_owners))
_spy_os.lstat = _spy_lstat
_spy_os.lchown = _spy_lchown
exec(_spy_os.environ['SPY_SCRIPT'], {'__name__': '__main__'})
`;

const downloadedAsRoot = async (endpoint: string, root: string, spyState: string, extraEnv: Record<string, string> = {}) => {
  const ran = await nodeProcesses.run({
    command: 'python3',
    args: ['-c', CHOWN_SPY],
    env: { HF_ENDPOINT: endpoint, REPO: 'acme/tiny', REVISION: '', FOLDER: 'acme-tiny', CACHE: root, SPY_STATE: spyState, SPY_SCRIPT: DOWNLOAD_SCRIPT, ...extraEnv },
  });
  const owners = existsSync(spyState) ? JSON.parse(readFileSync(spyState, 'utf8')) as Record<string, [number, number]> : {};
  return { ...ran, reported: reportedIn(ran.stdout), owners };
};

describe('the model download\'s script, telling how far it is', () => {
  it('reports the bytes it has of the listing\'s total and the file it is on while a file is still coming, then the whole', async () => {
    let release = (): void => undefined;
    const heldMidFile = (res: http.ServerResponse) => {
      res.writeHead(200, { 'content-length': '5' });
      res.write('hel');
      release = () => res.end('lo');
    };
    let heard = '';
    const midFile: DownloadReport[] = [];
    const ran = await downloaded(await huggingFace(heldMidFile), cache(), (chunk) => {
      heard += chunk;
      const seen = downloadReportsIn(heard).filter((report) => report.done === 5);
      if (seen.length > 0 && midFile.length === 0) {
        midFile.push(...seen);
        release();
      }
    });
    expect(ran.code).toBe(0);
    expect(midFile[0]).toMatchObject({ done: 5, total: 7, file: 'weights.bin' });
    expect(downloadReportsIn(ran.stdout).at(-1)).toMatchObject({ done: 7, total: 7 });
  });
});

describe('the model download\'s script, keeping only whole files', () => {
  it('reports a file whose answer ended short as cut off, which is asked again, and never marks it whole', async () => {
    const root = cache();
    const ran = await downloaded(await huggingFace(cutShort), root);
    expect(ran.code).not.toBe(0);
    expect(ran.reported).toMatchObject({ code: 'ECONNRESET', said: 'the answer ended after 3 of 5 bytes' });
    expect(judgedDownload('acme/tiny', ran.reported!).final).toBe(false);
    expect(existsSync(join(root, 'acme-tiny', 'weights.bin'))).toBe(false);
    expect(existsSync(join(root, 'acme-tiny.complete'))).toBe(false);
  });

  it('fails for good when an answer is longer than the listing says, as asking again gets the same answer', async () => {
    const root = cache();
    const ran = await downloaded(await huggingFace((res) => res.end('hello!')), root);
    expect(ran.code).not.toBe(0);
    expect(judgedDownload('acme/tiny', ran.reported!)).toEqual({ final: true, why: expect.stringMatching(/weights\.bin: the answer was 6 bytes, more than the 5 Hugging Face lists for it$/) as unknown });
    expect(existsSync(join(root, 'acme-tiny', 'weights.bin'))).toBe(false);
    expect(existsSync(join(root, 'acme-tiny.complete'))).toBe(false);
  });

  const shortenedThenAgain = async (stillMarkedComplete: boolean) => {
    const root = cache();
    const endpoint = await huggingFace(whole);
    expect((await downloaded(endpoint, root)).code).toBe(0);
    truncateSync(join(root, 'acme-tiny', 'weights.bin'), 2);
    if (!stillMarkedComplete) unlinkSync(join(root, 'acme-tiny.complete'));
    const again = await downloaded(endpoint, root);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('fetched weights.bin');
    expect(readFileSync(join(root, 'acme-tiny', 'weights.bin'), 'utf8')).toBe('hello');
    return again;
  };

  it('downloads again a kept file whose size is not the listing\'s', async () => {
    expect((await shortenedThenAgain(false)).stdout).toContain('kept config.json');
  });

  it('downloads again a file a cache marked complete holds short of the listing\'s size', async () => {
    await shortenedThenAgain(true);
  });

  it('finds a cache marked complete whose files are the listing\'s sizes already on the machine', async () => {
    const root = cache();
    const endpoint = await huggingFace(whole);
    expect((await downloaded(endpoint, root)).code).toBe(0);
    const again = await downloaded(endpoint, root);
    expect(again.stdout).toContain('already on this machine');
    expect(again.stdout).not.toContain('fetched');
  });

  it('writes down which model the folder holds, as its folder name cannot be turned back into one', async () => {
    const root = cache();
    expect((await downloaded(await huggingFace(whole), root)).code).toBe(0);
    expect(modelSourceIn(readFileSync(join(root, 'acme-tiny.complete'), 'utf8'))).toEqual({ repo: 'acme/tiny' });

    const variant = cache();
    expect((await downloaded(await huggingFace(whole), variant, undefined, { REVISION: 'main', FILE: 'weights.bin' })).code).toBe(0);
    expect(modelSourceIn(readFileSync(join(variant, 'acme-tiny.complete'), 'utf8'))).toEqual({ repo: 'acme/tiny', revision: 'main', file: 'weights.bin' });
  });

  it('writes it down for weights an earlier Koala kept without saying, when they are deployed again, with no internet', async () => {
    const root = cache();
    expect((await downloaded(await huggingFace(whole), root)).code).toBe(0);
    truncateSync(join(root, 'acme-tiny.complete'), 0);
    const again = await downloaded('http://127.0.0.1:9', root);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('already on this machine');
    expect(modelSourceIn(readFileSync(join(root, 'acme-tiny.complete'), 'utf8'))).toEqual({ repo: 'acme/tiny' });
  });

  it('downloads every file at the commit its listing was read at, while main moves on', async () => {
    const root = cache();
    const ran = await downloaded(await huggingFace(whole), root);
    expect(ran.reported).toBeUndefined();
    expect(ran.code).toBe(0);
    expect(readFileSync(join(root, 'acme-tiny', 'weights.bin'), 'utf8')).toBe('hello');
  });

  it('says the machine\'s disk is full, with the path, final, and never blames Hugging Face', async () => {
    const root = cache();
    const endpoint = await huggingFace(whole);
    expect((await downloaded(endpoint, root)).code).toBe(0);
    unlinkSync(join(root, 'acme-tiny', 'weights.bin'));
    unlinkSync(join(root, 'acme-tiny.complete'));
    symlinkSync('/dev/full', join(root, 'acme-tiny', 'weights.bin.part'));
    const ran = await downloaded(endpoint, root);
    const part = join(root, 'acme-tiny', 'weights.bin.part');
    expect(ran.reported).toMatchObject({ disk: part, code: 'ENOSPC' });
    expect(judgedDownload('acme/tiny', ran.reported!)).toEqual({ final: true, why: `acme/tiny could not be written on the machine: its disk is full at ${part}` });
  });
});

describe('the model download\'s script, fetching one file of a repository', () => {
  const RAD_TREE = JSON.stringify([{ type: 'file', path: 'README.md', size: 2 }, { type: 'file', path: 'weights.bin', size: 5 }, { type: 'file', path: 'other.rad', size: 9 }]);

  it('downloads the file named alone, with no config.json, counts only its bytes and marks it whole', async () => {
    const root = cache();
    const ran = await downloaded(await huggingFace(whole, RAD_TREE), root, undefined, { FILE: 'weights.bin' });
    expect(ran.reported).toBeUndefined();
    expect(ran.code).toBe(0);
    expect(readFileSync(join(root, 'acme-tiny', 'weights.bin'), 'utf8')).toBe('hello');
    expect(existsSync(join(root, 'acme-tiny', 'README.md'))).toBe(false);
    expect(existsSync(join(root, 'acme-tiny.complete'))).toBe(true);
    expect(downloadReportsIn(ran.stdout).at(-1)).toMatchObject({ done: 5, total: 5 });
    const again = await downloaded(await huggingFace(whole, RAD_TREE), root, undefined, { FILE: 'weights.bin' });
    expect(again.stdout).toContain('already on this machine');
  });

  it('fails for good, saying so, when the repository has no file by that name', async () => {
    const root = cache();
    const ran = await downloaded(await huggingFace(whole, RAD_TREE), root, undefined, { FILE: 'missing.rad' });
    expect(ran.code).not.toBe(0);
    expect(ran.stderr).toContain('acme/tiny@main has no file missing.rad: check the file picked');
    expect(existsSync(join(root, 'acme-tiny.complete'))).toBe(false);
  });
});

describe('the model download\'s script, giving the cache and model files to the machine user', () => {
  it('chowns the cache root, model folder, nested subdirectories, files, listing and complete marker to CACHE_UID:CACHE_GID', async () => {
    const root = cache();
    const state = join(cache(), 'owners.json');
    const ran = await downloadedAsRoot(await huggingFace(whole, NESTED_TREE), root, state, { CACHE_UID: '1000', CACHE_GID: '1001' });
    expect(ran.code).toBe(0);
    const folder = join(root, 'acme-tiny');
    for (const target of [root, folder, join(folder, 'nested'), join(folder, 'config.json'), join(folder, 'nested', 'weights.bin'), `${folder}.listing`, `${folder}.complete`]) {
      expect(ran.owners[target], target).toEqual([1000, 1001]);
    }
  });

  it('fixes ownership of an already-downloaded root-owned model on cache hit before saying already on this machine', async () => {
    const root = cache();
    const endpoint = await huggingFace(whole, NESTED_TREE);
    expect((await downloaded(endpoint, root)).code).toBe(0);
    const state = join(cache(), 'owners.json');
    const again = await downloadedAsRoot(endpoint, root, state, { CACHE_UID: '1000', CACHE_GID: '1001' });
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('already on this machine');
    const folder = join(root, 'acme-tiny');
    for (const target of [root, folder, join(folder, 'nested'), join(folder, 'config.json'), join(folder, 'nested', 'weights.bin'), `${folder}.listing`, `${folder}.complete`]) {
      expect(again.owners[target], target).toEqual([1000, 1001]);
    }
  });

  it('gives the cache root, folder, listing, fetched files and in-flight .part file to the machine user even when a download cuts off midway', async () => {
    const root = cache();
    const state = join(cache(), 'owners.json');
    const ran = await downloadedAsRoot(await huggingFace(cutShort), root, state, { CACHE_UID: '1000', CACHE_GID: '1001' });
    expect(ran.code).not.toBe(0);
    const folder = join(root, 'acme-tiny');
    for (const target of [root, folder, `${folder}.listing`, join(folder, 'config.json'), join(folder, 'weights.bin.part')]) {
      expect(ran.owners[target], target).toEqual([1000, 1001]);
    }
  });

  it('writes directories as 0755 and files as 0644 (never world-writable) when given the current user\'s uid and gid', async () => {
    const uid = process.getuid?.();
    const gid = process.getgid?.();
    if (uid === undefined || gid === undefined) return;
    const root = cache();
    const ran = await downloaded(await huggingFace(whole, NESTED_TREE), root, undefined, { CACHE_UID: String(uid), CACHE_GID: String(gid) });
    expect(ran.code).toBe(0);
    const folder = join(root, 'acme-tiny');
    expect(statSync(folder).mode & 0o777).toBe(0o755);
    expect(statSync(join(folder, 'nested')).mode & 0o777).toBe(0o755);
    expect(statSync(join(folder, 'config.json')).mode & 0o777).toBe(0o644);
    expect(statSync(join(folder, 'nested', 'weights.bin')).mode & 0o777).toBe(0o644);
    expect(statSync(`${folder}.listing`).mode & 0o777).toBe(0o644);
    expect(statSync(`${folder}.complete`).mode & 0o777).toBe(0o644);
  });

  it('fails loudly as a final disk error when changing ownership is refused, and refuses mismatched or negative ownership env vars', async () => {
    const root = cache();
    const endpoint = await huggingFace(whole);
    const mismatched = await downloaded(endpoint, root, undefined, { CACHE_UID: '1000' });
    expect(mismatched.code).not.toBe(0);
    expect(mismatched.stderr).toContain('CACHE_UID and CACHE_GID');

    const negative = await downloaded(endpoint, root, undefined, { CACHE_UID: '-1', CACHE_GID: '1000' });
    expect(negative.code).not.toBe(0);

    if (process.getuid?.() !== 0) {
      const refused = await downloaded(endpoint, root, undefined, { CACHE_UID: '0', CACHE_GID: '0' });
      expect(refused.code).not.toBe(0);
      expect(refused.reported).toMatchObject({ disk: root, code: 'EPERM' });
      expect(judgedDownload('acme/tiny', refused.reported!).final).toBe(true);
    }
  });
});
