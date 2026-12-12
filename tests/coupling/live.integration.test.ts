import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stagedIn } from './proof-store.js';
import { afterMeasuredSuite, liveProcesses, sample } from './live.js';
import { blobHash } from './staged.js';

const HOOK = resolve(import.meta.dirname, 'live-hook.mjs');
const TSX = resolve(import.meta.dirname, '..', '..', 'node_modules', '.bin', 'tsx');

let place = '';
let watcher: ChildProcess | undefined;
afterEach(() => {
  if (watcher?.pid) process.kill(-watcher.pid, 'SIGKILL');
  watcher = undefined;
  if (place) rmSync(place, { recursive: true, force: true });
});

const until = async <T>(found: () => T | undefined): Promise<T> => {
  for (;;) {
    const value = found();
    if (value !== undefined) return value;
    await new Promise((done) => setTimeout(done, 50));
  }
};

describe('the hook in a process run as Koala\'s pods run theirs, under tsx watch from a relative entry', () => {
  it('answers the sampler, and once the watcher restarts it, answers again under its new pid while the old one is waited on no more', async () => {
    place = mkdtempSync(join(tmpdir(), 'coupling-live-hook-'));
    const app = join(place, 'app', 'apps', 'backend');
    mkdirSync(join(app, 'src'), { recursive: true });
    const entry = join(app, 'src', 'index.ts');
    writeFileSync(entry, 'const kept: number[] = [];\nsetInterval(() => { kept.push(kept.length); }, 1000);\n');
    const live = join(place, 'live');
    mkdirSync(join(live, 'raw'), { recursive: true });
    watcher = spawn(TSX, ['watch', 'src/index.ts'], {
      cwd: app,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, COUPLING_LIVE_DIR: live, NODE_V8_COVERAGE: join(live, 'raw'), NODE_OPTIONS: `--enable-source-maps --import ${HOOK}` },
    });
    const first = await until(() => liveProcesses(live)[0]);
    await sample('one', live);
    expect(readdirSync(join(live, 'raw', 'startup')).some((name) => name.startsWith(`coverage-${first}-`))).toBe(true);

    writeFileSync(entry, 'const kept: string[] = [];\nsetInterval(() => { kept.push(String(kept.length)); }, 1000);\n');
    const second = await until(() => liveProcesses(live).find((pid) => pid !== first));
    await until(() => (liveProcesses(live).includes(first) ? undefined : true));
    await sample('two', live);
    await sample('three', live);
    expect(liveProcesses(live)).toEqual([second]);
    expect(readdirSync(join(live, 'raw', 'startup')).filter((name) => name.endsWith('.json')).map((name) => name.split('-')[1])).toEqual([String(second)]);
    expect(readdirSync(join(live, 'raw', 'three')).some((name) => name.startsWith(`coverage-${second}-`))).toBe(true);
    expect(existsSync(join(live, 'pids', String(first)))).toBe(true);
  });

  it('records what the process ran during a suite that passed as the suite\'s run, by the function in the source that ran it', async () => {
    place = mkdtempSync(join(tmpdir(), 'coupling-live-hook-'));
    const app = join(place, 'apps', 'backend');
    mkdirSync(join(app, 'src'), { recursive: true });
    const ticks = join(place, 'ticks');
    writeFileSync(join(app, 'src', 'index.ts'), `import { writeFileSync } from 'node:fs';\nlet count = 0;\nfunction tick(): void {\n  count += 1;\n  writeFileSync(${JSON.stringify(ticks)}, String(count));\n}\nsetInterval(tick, 20);\n`);
    const live = join(place, 'live');
    mkdirSync(join(live, 'raw'), { recursive: true });
    watcher = spawn(TSX, ['src/index.ts'], {
      cwd: app,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, COUPLING_LIVE_DIR: live, NODE_V8_COVERAGE: join(live, 'raw'), NODE_OPTIONS: `--enable-source-maps --import ${HOOK}` },
    });
    await until(() => liveProcesses(live)[0]);
    await sample(undefined, live);
    const before = await until(() => (existsSync(ticks) ? readFileSync(ticks, 'utf8') : undefined));
    await until(() => (readFileSync(ticks, 'utf8') !== before ? true : undefined));
    writeFileSync(join(place, 'package-lock.json'), JSON.stringify({ packages: {} }));
    writeFileSync(join(place, 'dependencies.pins.json'), JSON.stringify({ components: [] }));
    const staged = join(place, 'staged');
    await afterMeasuredSuite('tests/fixture-live.ts', true, { dir: live, root: place, staged });
    const { runs } = stagedIn(staged);
    expect(runs.map((run) => [run.test, run.passed])).toEqual([['startup', true], ['tests/fixture-live.ts', true]]);
    const suite = runs.find((run) => run.test === 'tests/fixture-live.ts');
    expect(suite?.parts.map((part) => part.hashes?.['apps/backend/src/index.ts'])).toEqual([blobHash(readFileSync(join(app, 'src', 'index.ts')))]);
    const ticked = (suite?.parts[0]?.files['apps/backend/src/index.ts'] ?? []).filter((range) => range.fn === 'tick');
    expect(ticked.reduce((sum, range) => sum + range.count, 0)).toBeGreaterThan(0);
  });
});
