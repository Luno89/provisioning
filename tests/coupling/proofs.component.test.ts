import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { judge } from '@koala/coupling';
import { aliveNow } from '@koala/environments/run';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { innerRunEnv } from '../tiers/inner-run.js';
import type { Ran } from './collect.js';
import { buildGraph, isTest } from './graph.js';
import { linesNowIn } from './impact.js';
import { stagedIn } from './proof-store.js';
import { ownerOfTag } from './staged.js';
import { blobHash, chosenProofs, foldRuns, runsFromProofs, type StagedRun } from './proofs.js';
import { codebaseOf } from './v2.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const VITEST = join(CHECKOUT, 'node_modules', '.bin', 'vitest');
const FIXTURE = join(import.meta.dirname, 'fixture-proofs');
const PREFIX = `${relative(CHECKOUT, FIXTURE)}/`;
const aPlace = freshPlaces('proofs-');

const inFixturePath = (file: string): string => (file.startsWith(PREFIX) ? file.slice(PREFIX.length) : file);
const inFixture = <T>(byFile: Readonly<Record<string, T>>): Record<string, T> =>
  Object.fromEntries(Object.entries(byFile).map(([file, value]) => [inFixturePath(file), value]));
const rebased = (run: StagedRun): StagedRun => ({
  ...run,
  test: inFixturePath(run.test),
  parts: run.parts.map((part): Ran => ({ ...part, testFile: inFixturePath(part.testFile), files: inFixture(part.files), ...(part.hashes ? { hashes: inFixture(part.hashes) } : {}) })),
});

describe('proofs from a real run of test files, two of them failing', () => {
  it('keeps the passing file\'s edges proven and leaves only the failing files\' edges unproven, with no gather, each kept with the content of its test file, even one that failed before running anything', async () => {
    const place = aPlace();
    const staged = join(place, 'staged');
    const ran = await here.run({ command: VITEST, args: ['run'], cwd: FIXTURE, env: { ...process.env, ...innerRunEnv({ COUPLING_COVERAGE: staged, CI: '1', FORCE_COLOR: '0' }) } });
    expect(ran.code, `${ran.stdout}${ran.stderr}`).toBe(1);

    const found = stagedIn(staged);
    expect(found.going).toEqual([]);
    expect(found.neverEnded).toEqual([]);
    const owners = found.ended.map((folder) => ownerOfTag(basename(folder)));
    expect(owners).toHaveLength(1);
    expect(owners.map((owner) => owner !== undefined && !aliveNow(owner))).toEqual([true]);
    const graph = buildGraph({ projects: [{ tsconfig: join(FIXTURE, 'tsconfig.json'), owns: () => true }], root: FIXTURE, calledFrom: (file) => !isTest(file) });
    const now = Object.fromEntries(readdirSync(join(FIXTURE, 'src')).map((name) => [`src/${name}`, blobHash(readFileSync(join(FIXTURE, 'src', name)))]));
    const kept = foldRuns(graph, found.runs.map(rebased), now);
    const { runs, failed } = runsFromProofs(chosenProofs(kept, now, () => false, () => false), graph, now, linesNowIn(CHECKOUT));
    const judged = judge(codebaseOf(graph, runs, { changed: [] }), { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 });
    const proven = (file: string): string[] | undefined => judged.links.find((link) => link.id.startsWith(`${file}:`))?.provenAt;

    expect(failed).toEqual(['src/stock.test.ts', 'src/unwritten.test.ts']);
    expect(kept.map((proof) => [proof.test, proof.passed, proof.layer, proof.testHash === now[proof.test]])).toEqual([['src/container.test.ts', true, 'container', true], ['src/order.test.ts', true, 'unit', true], ['src/spawns.test.ts', true, 'component', true], ['src/stock.test.ts', false, 'unit', true], ['src/unwritten.test.ts', false, 'unit', true]]);
    expect(proven('src/order.ts')).toEqual(['unit']);
    expect(proven('src/stock.ts')).toEqual([]);
  });
});
