import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeProcesses } from '../../platform/index.js';
import { loopbackServers } from '../../platform/testing/loopback-server.js';
import { DOWNLOAD_SCRIPT, downloadReportsIn, judgedDownload, type DownloadReport } from './model-download-job.js';
import { reportedIn } from './python-reach.js';

const TREE = JSON.stringify([{ type: 'file', path: 'config.json', size: 2 }, { type: 'file', path: 'weights.bin', size: 5 }]);
const made: string[] = [];
const loopback = loopbackServers();

afterEach(async () => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const COMMIT = 'c0ffee';

const huggingFace = (weights: (res: http.ServerResponse) => void): Promise<string> => loopback.serve((req, res) => {
  if (req.url === '/api/models/acme/tiny/revision/main') { res.end(JSON.stringify({ sha: COMMIT })); return; }
  if (req.url?.startsWith('/api/models/acme/tiny/tree/main') || req.url?.startsWith(`/api/models/acme/tiny/tree/${COMMIT}`)) { res.end(TREE); return; }
  if (req.url === '/acme/tiny/resolve/main/config.json' || req.url === `/acme/tiny/resolve/${COMMIT}/config.json`) { res.end('{}'); return; }
  if (req.url === `/acme/tiny/resolve/${COMMIT}/weights.bin`) { weights(res); return; }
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

const downloaded = async (endpoint: string, root: string, heard?: (chunk: string) => void) => {
  const ran = await nodeProcesses.run({ command: 'python3', args: ['-c', DOWNLOAD_SCRIPT], env: { HF_ENDPOINT: endpoint, REPO: 'acme/tiny', REVISION: '', FOLDER: 'acme-tiny', CACHE: root } }, heard ? { stdout: heard } : undefined);
  return { ...ran, reported: reportedIn(ran.stdout) };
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
