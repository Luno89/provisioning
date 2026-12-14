import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineScript } from '@koala/provision';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { repoBatsTools, runBats } from '../lib/shell-units.js';
import { startCollecting, type Ran } from './collect.js';
import { assemble, type Graph } from './graph.js';
import { judge, unitsRanBy } from './join.js';
import { readRan } from './ran-record.js';
import { shellEnds } from './shell-edges.js';
import { runAssembled, runScript, scriptExcerpt, shellRan, startsAShell, traceInto, type ShellRun } from './shell-trace.js';
import { layerOfRun } from './v2.js';

const ROOT = join(import.meta.dirname, '..', '..');
const SCRIPT = 'tests/coupling/fixture-shell/scripts/report.sh';
const CHILD = 'tests/coupling/fixture-shell/scripts/child.sh';
const TOP = 'tests/coupling/fixture-shell/scripts/top.sh';

const ranLines = (ran: ReturnType<typeof shellRan>, file: string) => (ran[file] ?? []).map((range) => `${range.start.line}-${range.end.line}`);

describe('scripts run under tests, traced line by line', () => {
  let dir: string;
  let bin: string;
  let restore: () => void;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'shell-trace-'));
    bin = mkdtempSync(join(tmpdir(), 'shell-bin-'));
    writeFileSync(join(bin, 'curl'), '#!/bin/sh\nprintf "curl %s\\n" "$*"\n', { mode: 0o755 });
    restore = traceInto(dir);
  });
  afterEach(() => { restore(); });
  const run = (shell: ShellRun, cwd = ROOT) => spawnSync(shell.command, shell.args, { cwd, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, ROOT_URL: 'http://root', ...shell.env } });

  it('records every line a script ran, a command over several lines as one, and a script it starts', () => {
    const ran = run(runScript(join(ROOT, SCRIPT), [], { posix: true }));
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toBe('start\ncurl -sS -d hello http://root/api/things\nchild\n');
    expect(ran.stderr).toBe('');
    const lines = shellRan(join(dir, 'run.trace'), ROOT);
    expect(ranLines(lines, SCRIPT)).toEqual(['2-2', '4-4', '7-8', '9-9', '14-14', '15-15', '16-16']);
    expect(ranLines(lines, CHILD)).toEqual(['2-2']);
  });

  it('keeps a script\'s own line numbers when only some of its functions are run, from any folder', () => {
    const ran = run({ command: 'sh', args: ['-c', scriptExcerpt(join(ROOT, SCRIPT), ['post'], 'set -eu\npost from-an-excerpt')], env: {} }, bin);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toBe('curl -sS -d from-an-excerpt http://root/api/things\n');
    expect(ranLines(shellRan(join(dir, 'run.trace'), ROOT), SCRIPT)).toEqual(['7-8', '9-9']);
  });

  it('attributes a script root assembles from its own file and the one it puts in to those files\' own lines', () => {
    const template = join(ROOT, 'tests/coupling/fixture-shell/scripts/served.sh');
    const inserted = join(ROOT, 'tests/coupling/fixture-shell/scripts/inserted.sh');
    const assembled = join(dir, 'assembled.sh');
    writeFileSync(assembled, machineScript(readFileSync(template, 'utf8'), readFileSync(inserted, 'utf8'), 'http://root'));
    const ran = run(runAssembled(assembled, { template, inserted, mark: '__FETCHED__' }, [], { posix: true }));
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toBe('one\ntwo\n');
    const lines = shellRan(join(dir, 'run.trace'), ROOT);
    expect(ranLines(lines, 'tests/coupling/fixture-shell/scripts/served.sh')).toEqual(['2-2', '4-4', '5-5']);
    expect(ranLines(lines, 'tests/coupling/fixture-shell/scripts/inserted.sh')).toEqual(['2-2']);
    expect(Object.keys(lines).filter((file) => file.includes('assembled'))).toEqual([]);
  });

  it('runs scripts untouched when coverage is off', () => {
    delete process.env.COUPLING_SHELL_TRACE;
    expect(runScript(join(ROOT, SCRIPT), ['a'])).toEqual({ command: 'bash', args: [join(ROOT, SCRIPT), 'a'], env: {} });
    const excerpt = scriptExcerpt(join(ROOT, SCRIPT), ['say'], 'say hi');
    expect(excerpt.split('\n').slice(0, 6)).toEqual(['', '', 'say() {', "  printf '%s\\n' \"$1\"", '}', '']);
    expect(readFileSync(join(ROOT, SCRIPT), 'utf8').split('\n').length + 1).toBe(excerpt.split('\n').length);
  });

  it('covers a script\'s curl only when the test ran that line and the handler it reaches', () => {
    run(runScript(join(ROOT, SCRIPT)));
    const handler = 'apps/backend/src/x/things.ts';
    const ends = shellEnds(ROOT, SCRIPT);
    expect(ends.map((end) => `${end.at} ${end.name}`)).toEqual(['7 POST /api/things', '12 GET /api/never']);
    const graph: Graph = {
      units: {
        sent: { id: 'sent', file: SCRIPT, name: 'post', line: 7, column: 1, start: 0, end: 0, inTest: false },
        never: { id: 'never', file: SCRIPT, name: 'never', line: 12, column: 1, start: 0, end: 0, inTest: false },
        handler: { id: 'handler', file: handler, name: 'things', line: 1, column: 1, start: 0, end: 0, inTest: false },
      },
      edges: ends.map((end) => ({ from: end.at === 7 ? 'sent' : 'never', site: { file: SCRIPT, line: end.at!, column: 1, start: 0, end: 0 }, to: ['handler'], through: 'http' as const })),
      unresolved: [],
      unmatched: [], records: [],
    };
    const runs: Ran[] = [{ testFile: 'x.test.ts', files: { ...shellRan(join(dir, 'run.trace'), ROOT), [handler]: [{ start: { line: 1, column: 1 }, end: { line: 9, column: 1 }, count: 1, fn: 'things' }] } }];
    expect(judge(graph, runs, () => 'component').map((entry) => entry.covered.length)).toEqual([1, 0]);
  });

  it('judges a script\'s function run by the lines its trace recorded within the function, and the script itself by its lines outside every function', () => {
    const units = (file: string, shell: () => ShellRun): string[] => {
      restore();
      const traced = mkdtempSync(join(tmpdir(), 'shell-trace-'));
      restore = traceInto(traced);
      const graph = assemble({ projects: [], root: ROOT, calledFrom: () => true, extraEnds: shellEnds(ROOT, file) }, []);
      const ran = run(shell());
      expect(ran.status, ran.stderr).toBe(0);
      const by = unitsRanBy(graph, [{ testFile: 'x.test.ts', files: shellRan(join(traced, 'run.trace'), ROOT) }]);
      return Object.values(graph.units).map((unit) => `${unit.name} ${unit.line}-${unit.ends?.line} ${by.has(unit.id) ? 'ran' : 'not run'}`);
    };

    expect(units(SCRIPT, () => runScript(join(ROOT, SCRIPT), [], { posix: true }))).toEqual(['post 6-10 ran', 'never 11-13 not run']);
    expect(units(TOP, () => ({ command: 'sh', args: ['-c', scriptExcerpt(join(ROOT, TOP), ['fetch'], 'set -eu\nfetch')], env: {} }))).toEqual(['fetch 3-5 ran', '(script) 1-7 not run']);
    expect(units(TOP, () => runScript(join(ROOT, TOP), [], { posix: true }))).toEqual(['fetch 3-5 ran', '(script) 1-7 ran']);
  });
});

describe('a script\'s unit tests, run by bats', () => {
  const BATS = 'tests/coupling/fixture-shell/scripts/tests/decide.bats';
  const DECIDE = 'tests/coupling/fixture-shell/scripts/decide.sh';
  const runsIn = (dir: string): Ran[] => readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => readRan(join(dir, name)));

  it('are each a unit run of their bats file, holding only the lines of the script under test that ran', async () => {
    const tools = repoBatsTools();
    if ('missing' in tools) expect.fail(tools.missing);
    const dir = mkdtempSync(join(tmpdir(), 'shell-units-'));
    const units = join(dir, 'units');
    const ran = runBats(tools, join(ROOT, BATS), { ...process.env, COUPLING_SHELL_UNITS: units });
    expect(ran.results.map((result) => `${result.ok ? 'ok' : 'not ok'} ${result.name}`), ran.stderr).toEqual(['ok a count over the limit is refused, saying so', 'ok a count within the limit is sent']);
    const collector = await startCollecting({ dir, root: ROOT, keep: () => false, shellUnits: units });
    await collector.take(join(ROOT, 'tests/coupling/shell-trace.integration.test.ts'));
    const unit = runsIn(dir).find((one) => one.testFile === BATS);
    expect(Object.keys(unit?.files ?? {})).toEqual([DECIDE]);
    expect(layerOfRun(unit!)).toBe('unit');
    expect(unit).toMatchObject({ tags: ['unit'], ranBy: 'tests/coupling/shell-trace.integration.test.ts' });
    expect(Object.keys(unit?.hashes ?? {})).toEqual([DECIDE, BATS]);
    const graph = assemble({ projects: [], root: ROOT, calledFrom: () => true, extraEnds: shellEnds(ROOT, DECIDE) }, []);
    const by = unitsRanBy(graph, [unit!]);
    expect(Object.values(graph.units).map((one) => `${one.name} ${by.has(one.id) ? 'ran' : 'not run'}`)).toEqual(['refused_over ran', 'never_run not run']);
    expect(existsSync(units)).toBe(false);
  });
});

describe('every test that runs one of Koala\'s scripts', () => {
  const NAMES_A_SCRIPT = /scripts\/[\w./-]*\.sh\b|ROOT_NODE\b/;
  const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((file) => file && !file.startsWith('tests/coupling/'));

  it('counts a test as starting a shell only by a call in its code, never by one written inside a fixture\'s text', () => {
    expect(startsAShell('a.test.ts', "it('runs', () => { spawnSync('bash', [join(ROOT, 'scripts/x.sh')]); });")).toBe(true);
    expect(startsAShell('a.test.ts', "it('runs', () => { execFileSync(\"sh\", ['-c', 'true']); });")).toBe(true);
    expect(startsAShell('a.test.ts', "const fixture = \"spawnSync('bash', ['scripts/x.sh'])\";\nit('places', () => { expect(place(fixture)).toBe(true); });")).toBe(false);
    expect(startsAShell('a.test.ts', "it('runs', () => { spawnSync(process.execPath, ['x.js']); });")).toBe(false);
  });

  it('runs it through shell-trace, so its lines count as covered', () => {
    const raw = files.filter((file) => {
      const text = readFileSync(join(ROOT, file), 'utf8');
      return startsAShell(file, text) && NAMES_A_SCRIPT.test(text) && !/from '[./]*(tests\/)?coupling\/shell-trace\.js'/.test(text);
    });
    expect(raw).toEqual([]);
  });
});
