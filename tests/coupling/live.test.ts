import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { thisProcess } from '@koala/environments/run';
import type { Ran } from './collect.js';
import { stagedIn } from './proof-store.js';
import { ownerOfTag } from './staged.js';
import { afterMeasuredSuite, beforeMeasuredSuite, browserFolder, checkoutPathOf, cmdlineOf, entriesOf, liveProcesses, measuringProblem, ranIn, resolvedArgs, sample, type CmdlineOf, type RawCoverage } from './live.js';
import { layerOfRun, pathTaken } from './v2.js';

const ENTRY = '/home/me/provisioning/apps/backend/src/worker-cluster.ts';
let dir = '';
let out = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  if (out) rmSync(out, { recursive: true, force: true });
  out = '';
});

function liveDir(): string {
  dir = mkdtempSync(join(tmpdir(), 'coupling-live-'));
  mkdirSync(join(dir, 'pids'), { recursive: true });
  mkdirSync(join(dir, 'raw'), { recursive: true });
  return dir;
}

const listed = (pid: number, entry = ENTRY, cwd?: string) => writeFileSync(join(dir, 'pids', String(pid)), cwd === undefined ? entry : `${entry}\n${cwd}`);

describe('which of the dev stack\'s processes the sampler waits for', () => {
  it('reads this very process\'s command line with its arguments as full paths, as the hook records its entry', () => {
    expect(cmdlineOf(process.pid)).toContain(process.execPath);
    expect(cmdlineOf(2 ** 22 + 1)).toBeUndefined();
  });

  it('takes a listed pid as the process it was only while its command line still names the entry it recorded', () => {
    liveDir();
    listed(101);
    listed(202);
    listed(303);
    const cmdlines: Record<number, string> = {
      101: `node --import tsx ${ENTRY}`,
      202: '/usr/lib/chromium/chromium --type=renderer',
    };
    const read: CmdlineOf = (pid) => cmdlines[pid];
    expect(liveProcesses(dir, read)).toEqual([101]);
    expect(readdirSync(join(dir, 'pids')).sort()).toEqual(['101', '202', '303']);
  });

  it('does not wait for a pid now held by another program\'s thread, which never answers, and finishes once the stack\'s own process has', async () => {
    liveDir();
    listed(101);
    listed(19808);
    const read: CmdlineOf = (pid) => (pid === 101 ? `node ${ENTRY}` : pid === 19808 ? 'chromium --type=utility' : undefined);
    const sampled = sample('suite', dir, read);
    const asked = await new Promise<string>((done) => {
      const look = () => {
        try {
          done(readFileSync(join(dir, 'request'), 'utf8'));
        } catch {
          setTimeout(look, 10);
        }
      };
      look();
    });
    writeFileSync(join(dir, 'pids', '101.taken'), asked);
    await sampled;
    expect(readdirSync(join(dir, 'raw')).sort()).toEqual(['startup', 'suite']);
  });

  it('takes a process in Koala\'s pods, whose working folder the host may not read, by the folder its hook recorded, and names its entry under the pods\' source', () => {
    liveDir();
    const podEntry = '/app/apps/backend/src/index.ts';
    listed(4242, podEntry, '/app/apps/backend');
    listed(4343, podEntry);
    const args = ['/usr/local/bin/node', '--require', '/app/node_modules/tsx/dist/preflight.cjs', 'src/index.ts'];
    const read: CmdlineOf = (_pid, cwd) => resolvedArgs(args, cwd);
    expect(liveProcesses(dir, read)).toEqual([4242]);
    expect(entriesOf(dir, read)).toEqual([podEntry]);
  });
});

describe('what ship asks of the processes measured', () => {
  it('refuses a stack measuring nothing, and one measuring root but not Koala\'s pods', () => {
    expect(measuringProblem([])).toMatch(/COUPLING_LIVE=1 npm run dev/);
    expect(measuringProblem([ENTRY])).toMatch(/not your Koala's pods/);
    expect(measuringProblem([ENTRY, '/app/apps/backend/src/worker-engine.ts'])).toBeUndefined();
  });
});

describe('what Koala\'s pods ran, counted as the checkout\'s own files', () => {
  it('maps the pods\' source folder onto the checkout and leaves every other path as it is', () => {
    expect(checkoutPathOf('/app/apps/backend/src/index.ts', '/home/me/provisioning')).toBe('/home/me/provisioning/apps/backend/src/index.ts');
    expect(checkoutPathOf('/application/x.ts', '/home/me/provisioning')).toBe('/application/x.ts');
    expect(checkoutPathOf('/home/me/provisioning/apps/backend/src/index.ts', '/home/me/provisioning')).toBe('/home/me/provisioning/apps/backend/src/index.ts');
  });

  it('gives a pod\'s coverage and the host\'s of the same file the same path in the checkout', () => {
    const script = (url: string) => ({
      url,
      functions: [{ functionName: 'serve', ranges: [{ startOffset: 0, endOffset: 10, count: 1 }] }],
    });
    const map = { lineLengths: [20], data: { version: 3 as const, sources: ['index.ts'], names: [], mappings: 'AAAA' } };
    const pod = 'file:///app/apps/backend/src/index.ts';
    const host = 'file:///home/me/provisioning/apps/backend/src/index.ts';
    const library = 'file:///app/node_modules/x/index.js';
    const coverage: RawCoverage = {
      result: [script(pod), script(host), script(library)],
      'source-map-cache': { [pod]: map, [host]: map, [library]: map },
    };
    const ran = ranIn(coverage, '/home/me/provisioning');
    expect(Object.keys(ran)).toEqual(['apps/backend/src/index.ts']);
    const range = { start: { line: 1, column: 1 }, end: { line: 1, column: 1 }, count: 1, fn: 'serve' };
    expect(ran['apps/backend/src/index.ts']).toEqual([range, range]);
  });
});

describe('a live suite run against a measuring dev stack, recorded for the coupler', () => {
  const CHECKOUT = '/home/me/provisioning';
  const POD_ENTRY = '/app/apps/backend/src/index.ts';
  const AT = '2026-12-11T00:00:00.000Z';
  const LOCK = JSON.stringify({ packages: { 'node_modules/mongodb': { version: '6.21.0' } } });
  const PINS = JSON.stringify({ components: [{ kind: 'image', name: 'mongo', version: '8.0.38' }] });
  const running: CmdlineOf = (pid) => (pid === 101 ? `node ${ENTRY}` : pid === 202 ? `node --import tsx ${POD_ENTRY}` : undefined);

  function measuredDir(): void {
    out = mkdtempSync(join(tmpdir(), 'coupling-out-'));
    dir = join(out, 'live');
    mkdirSync(join(dir, 'pids'), { recursive: true });
    mkdirSync(join(dir, 'raw'), { recursive: true });
    listed(101);
    listed(202, POD_ENTRY);
  }

  const covered = (count: number): RawCoverage => {
    const url = `file://${CHECKOUT}/apps/backend/src/index.ts`;
    return {
      result: [{ url, functions: [{ functionName: 'serve', ranges: [{ startOffset: 0, endOffset: 10, count }] }] }],
      'source-map-cache': { [url]: { lineLengths: [20], data: { version: 3, sources: ['index.ts'], names: [], mappings: 'AAAA' } } },
    };
  };

  function answering(pid: number, counts: number[]): () => void {
    let answered = '';
    let stopped = false;
    const look = (): void => {
      if (stopped) return;
      const asked = existsSync(join(dir, 'request')) ? readFileSync(join(dir, 'request'), 'utf8') : '';
      if (asked && asked !== answered) {
        if (!answered) writeFileSync(join(dir, 'pids', `${pid}.first`), asked);
        writeFileSync(join(dir, 'raw', `coverage-${pid}-${counts.length}.json`), JSON.stringify(covered(counts.shift() ?? 0)));
        answered = asked;
        writeFileSync(join(dir, 'pids', `${pid}.taken`), asked);
      }
      setTimeout(look, 10);
    };
    look();
    return () => { stopped = true; };
  }

  const serveCounts = (parts: readonly Ran[] | undefined): number[] =>
    (parts ?? []).flatMap((part) => part.files['apps/backend/src/index.ts'] ?? []).filter((range) => range.fn === 'serve').map((range) => range.count);

  it('refuses to measure a suite while the dev stack measures nothing it runs', async () => {
    out = mkdtempSync(join(tmpdir(), 'coupling-out-'));
    dir = join(out, 'live');
    await expect(beforeMeasuredSuite(dir, () => undefined)).rejects.toThrow(/COUPLING_LIVE=1 npm run dev/);
  });

  async function measuredSuite(passed: boolean): Promise<string> {
    measuredDir();
    const stops = [answering(101, [1, 2]), answering(202, [1, 2])];
    try {
      await beforeMeasuredSuite(dir, running);
      return await afterMeasuredSuite('tests/v1-live.ts', passed, { dir, root: CHECKOUT, read: running, staged: join(out, 'staged'), lock: LOCK, pins: PINS, at: AT });
    } finally {
      stops.forEach((stop) => stop());
    }
  }

  it('keeps what the stack ran during a suite that passed as that suite\'s run, apart from what it ran before, staged for the coupler as the vm layer', async () => {
    expect(await measuredSuite(true)).toContain('tests/v1-live.ts');
    const { runs, going, ended } = stagedIn(join(out, 'staged'));
    expect(going).toEqual([]);
    expect(ended.map((folder) => ownerOfTag(basename(folder)))).toEqual([thisProcess()]);
    expect(runs.map(({ test, at, passed, versions }) => ({ test, at, passed, versions }))).toEqual([
      { test: 'startup', at: AT, passed: true, versions: { mongodb: '6.21.0 mongo@8.0.38' } },
      { test: 'tests/v1-live.ts', at: AT, passed: true, versions: { mongodb: '6.21.0 mongo@8.0.38' } },
    ]);
    const [startup, suite] = runs;
    expect(serveCounts(suite?.parts)).toEqual([2, 2]);
    expect(serveCounts(startup?.parts)).toEqual([1, 1]);
    expect(runs.map((run) => layerOfRun(pathTaken(run.test, run.parts)))).toEqual(['vm', 'vm']);
    expect(readdirSync(join(dir, 'raw')).filter((name) => !name.endsWith('.json'))).toEqual(['startup']);
  });

  it('keeps nothing of a suite whose pages ran a script no source map names, since what it ran cannot all be named', async () => {
    measuredDir();
    const stops = [answering(101, [1, 2]), answering(202, [1, 2])];
    try {
      await beforeMeasuredSuite(dir, running);
      mkdirSync(browserFolder(dir), { recursive: true });
      writeFileSync(join(browserFolder(dir), 'page.json'), JSON.stringify({ result: [], unmapped: ['http://127.0.0.1:4000/assets/index-3f9a.js has no source map'] }));
      const said = await afterMeasuredSuite('tests/browser-live.ts', true, { dir, root: CHECKOUT, read: running, staged: join(out, 'staged'), lock: LOCK, pins: PINS, at: AT });
      expect(said).toBe('what tests/browser-live.ts ran is not kept, since its pages ran what no source map names: http://127.0.0.1:4000/assets/index-3f9a.js has no source map');
    } finally {
      stops.forEach((stop) => stop());
    }
    expect(stagedIn(join(out, 'staged')).runs).toEqual([]);
    expect(existsSync(browserFolder(dir))).toBe(false);
  });

  it('keeps a suite that failed as failed, so the edges it last proved are unproven, and keeps none of what the stack ran during it', async () => {
    expect(await measuredSuite(false)).toMatch(/failed/);
    const { runs, ended } = stagedIn(join(out, 'staged'));
    expect(runs.map(({ test, passed, parts }) => ({ test, passed, parts }))).toEqual([{ test: 'tests/v1-live.ts', passed: false, parts: [] }]);
    expect(ended.map((folder) => ownerOfTag(basename(folder)))).toEqual([thisProcess()]);
    expect(readdirSync(join(dir, 'raw')).filter((name) => !name.endsWith('.json'))).toEqual(['startup']);
  });
});
