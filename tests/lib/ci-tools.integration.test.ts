import { execFile } from 'node:child_process';
import type { Followed } from '@koala/engine-core/processes';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { here } from './processes.js';
import { until, waiting } from './until.js';

const run = promisify(execFile);
const SCRIPTS = resolve(import.meta.dirname, '..', '..', 'scripts');
const TOOL = '#!/usr/bin/env bash\necho "the tool ran"\n';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function aRepoPinning(url: string, pinned: { sha256: string; fetch: string } = { sha256: createHash('sha256').update(TOOL).digest('hex'), fetch: 'binary' }): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), 'ci-tools-'));
  cleanups.push(() => rm(repo, { recursive: true, force: true }));
  await mkdir(join(repo, 'scripts', 'lib'), { recursive: true });
  await copyFile(join(SCRIPTS, 'ci-tools.sh'), join(repo, 'scripts', 'ci-tools.sh'));
  await copyFile(join(SCRIPTS, 'lib', 'fetched.sh'), join(repo, 'scripts', 'lib', 'fetched.sh'));
  await copyFile(join(SCRIPTS, 'pin.mjs'), join(repo, 'scripts', 'pin.mjs'));
  await writeFile(join(repo, 'dependencies.pins.json'), JSON.stringify({ components: [{ name: 'the-tool', version: '1.0.0', sha256: pinned.sha256, source: url, fetch: pinned.fetch, ciTool: true }] }));
  await run('git', ['init', '-q', repo]);
  return repo;
}

function aServerHoldingTheFirstDownload(): Promise<{ url: string; requests: () => number; release: () => void }> {
  let requests = 0;
  const held: ServerResponse[] = [];
  let released = false;
  const server: Server = createServer((_request, response) => {
    requests += 1;
    if (released) response.end(TOOL);
    else held.push(response);
  });
  cleanups.push(() => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }));
  return new Promise((done) => server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number };
    done({
      url: `http://127.0.0.1:${port}/the-tool`,
      requests: () => requests,
      release: () => { released = true; for (const response of held.splice(0)) response.end(TOOL); },
    });
  }));
}

async function descendantsOf(roots: readonly number[]): Promise<string[]> {
  const { stdout } = await run('ps', ['-e', '-o', 'pid=,ppid=,comm=']);
  const rows = stdout.trim().split('\n').map((line) => line.trim().split(/\s+/)).map(([pid, ppid, comm]) => ({ pid: Number(pid), ppid: Number(ppid), comm: comm ?? '' }));
  const inTree = new Set(roots);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) if (!inTree.has(row.pid) && inTree.has(row.ppid)) { inTree.add(row.pid); grew = true; }
  }
  return rows.filter((row) => inTree.has(row.pid) && !roots.includes(row.pid)).map((row) => row.comm);
}

function aCaller(repo: string, kept = join(repo, 'kept')): { caller: Followed; ended: Promise<{ code: number; out: string; err: string }> } {
  const caller = here.start({ command: 'bash', args: [join(repo, 'scripts', 'ci-tools.sh'), 'the-tool'], cwd: repo, env: { CI_TOOLS: join(repo, '.ci-tools'), CI_TOOLS_KEPT: kept } });
  return { caller, ended: caller.ended.then(({ code, stdout, stderr }) => ({ code, out: stdout.trim(), err: stderr })) };
}

async function aServerOf(body: Buffer): Promise<string> {
  const server: Server = createServer((_request, response) => { response.end(body); });
  cleanups.push(() => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }));
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}/the-library.tar.gz`)));
}

async function aLibraryTarball(): Promise<Buffer> {
  const folder = await mkdtemp(join(tmpdir(), 'ci-tools-library-'));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'the-library-1.0.0'));
  await writeFile(join(folder, 'the-library-1.0.0', 'load.bash'), 'the_library_loaded=1\n');
  await run('tar', ['-czf', join(folder, 'the-library.tar.gz'), '-C', folder, 'the-library-1.0.0']);
  return readFile(join(folder, 'the-library.tar.gz'));
}

describe('fetching a pinned test tool', () => {
  it('unpacks a pinned library, which is a file to load rather than a program, and prints where its file is', async () => {
    const tarball = await aLibraryTarball();
    const repo = await aRepoPinning(await aServerOf(tarball), { sha256: createHash('sha256').update(tarball).digest('hex'), fetch: 'library:the-library-1.0.0/load.bash' });
    const result = await aCaller(repo).ended;
    const path = join(repo, '.ci-tools', 'the-tool-1.0.0', 'the-library-1.0.0', 'load.bash');
    expect(result, result.err).toMatchObject({ code: 0, out: path });
    expect(await readFile(path, 'utf8')).toBe('the_library_loaded=1\n');
  });

  it('refuses a library whose download is not the one pinned, unpacking nothing', async () => {
    const tarball = await aLibraryTarball();
    const repo = await aRepoPinning(await aServerOf(tarball), { sha256: '0'.repeat(64), fetch: 'library:the-library-1.0.0/load.bash' });
    const result = await aCaller(repo).ended;
    expect(result.code).toBe(1);
    expect(result.err).toContain('the-tool 1.0.0 does not match its pinned checksum');
    expect(existsSync(join(repo, '.ci-tools', 'the-tool-1.0.0'))).toBe(false);
  });

  it('downloads it once for every checkout on this computer, and again only when what was kept is not the one pinned', async () => {
    const server = await aServerHoldingTheFirstDownload();
    server.release();
    const kept = await mkdtemp(join(tmpdir(), 'ci-tools-kept-'));
    cleanups.push(() => rm(kept, { recursive: true, force: true }));
    for (const checkout of [await aRepoPinning(server.url), await aRepoPinning(server.url)]) {
      const result = await aCaller(checkout, kept).ended;
      expect(result, result.err).toMatchObject({ code: 0, out: join(checkout, '.ci-tools', 'the-tool') });
      expect((await run(result.out, [])).stdout.trim()).toBe('the tool ran');
    }
    expect(server.requests()).toBe(1);

    await writeFile(join(kept, createHash('sha256').update(TOOL).digest('hex')), 'cut off');
    const third = await aRepoPinning(server.url);
    const result = await aCaller(third, kept).ended;
    expect(result, result.err).toMatchObject({ code: 0 });
    expect((await run(result.out, [])).stdout.trim()).toBe('the tool ran');
    expect(server.requests()).toBe(2);
  });

  it('downloads it once when several test files ask for it at the same time, and every one of them gets a tool that runs', async () => {
    const server = await aServerHoldingTheFirstDownload();
    const repo = await aRepoPinning(server.url);
    const callers = Array.from({ length: 4 }, () => aCaller(repo));
    cleanups.push(async () => { for (const { caller } of callers) caller.stop(); });
    const pids = callers.map(({ caller }) => caller.pid!);

    const exited: string[] = [];
    for (const { ended } of callers) void ended.then((result) => { exited.push(`a caller exited ${result.code} before the download was let go: ${result.err.trim()}`); });
    await until('every caller is downloading or waiting its turn', async () => {
      const busy = (await descendantsOf(pids)).filter((comm) => comm === 'curl' || comm === 'flock');
      return busy.length >= callers.length ? true : waiting(`${busy.length} of ${callers.length} callers are downloading or waiting`);
    }, async () => exited[0]);
    server.release();
    const results = await Promise.all(callers.map(({ ended }) => ended));

    expect(server.requests()).toBe(1);
    for (const result of results) {
      expect(result).toMatchObject({ code: 0, out: join(repo, '.ci-tools', 'the-tool') });
      expect((await run(result.out, [])).stdout.trim()).toBe('the tool ran');
    }
  });
});
