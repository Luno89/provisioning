import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proofStore } from '../coupling/artifacts.js';
import { fileHashes, historyOf } from '../coupling/impact.js';
import { keepProofs, proofsIn } from '../coupling/proof-store.js';
import { chosenProofs, type KeptProof } from '../coupling/proofs.js';
import { packRecords, unpackRecords } from './carry-records.js';
import { freshPlaces } from './fresh-places.js';
import { readRecord, writeRecord } from './gate-records.js';
import { keepPassed, passedDir } from './passed-on.js';
import { said } from './processes.js';
import { gitIn, smallRepo, writeIn } from './small-repo.js';
import { gatesDir } from './suite-contract.js';
import { timingRecordOf } from './timing-record.js';
import { keepTimings, timingsIn, type Timed } from './timings.js';

const aPlace = freshPlaces('carry-records-');
afterEach(() => { vi.unstubAllEnvs(); });

const CODE = 'packages/a.ts';
const TEST = 'packages/a.test.ts';
const PRINTED = 'what a failed step printed';
const CODES = 'b'.repeat(32);
const took = (at: string, name: string): Timed => ({ at, commit: 'c1', kind: 'file', name, seconds: 1 });

const named = (repo: string): void => {
  gitIn(repo, 'config', 'user.email', 'w@t');
  gitIn(repo, 'config', 'user.name', 'w');
};

function proofOf(repo: string, at: string): KeptProof {
  const hash = (file: string): string => gitIn(repo, 'rev-parse', `HEAD:${file}`);
  return { test: TEST, at, passed: true, layer: 'unit', testHash: hash(TEST), files: { [CODE]: hash(CODE) }, versions: {}, links: [], units: [] };
}

async function twoComputers() {
  const place = aPlace();
  const first = join(place, 'first');
  const second = join(place, 'second');
  mkdirSync(first);
  const { first: commit } = smallRepo(first, { [CODE]: 'export const a = 1;\n', [TEST]: 'a test\n' });
  named(first);
  await said('git', 'clone', '-q', first, second);
  named(second);
  keepProofs(proofStore(first), [proofOf(first, '2026-12-30T00:00:00.000Z')], join(first, 'staged'));
  writeRecord(first, { commit, failed: [{ name: 'lint', script: 'lint', at: 'then', why: [PRINTED] }] });
  keepTimings(timingRecordOf(first), [took('2026-12-30T00:00:00.000Z', TEST)]);
  keepPassed(passedDir(first), CODES, [TEST], '2026-12-30T00:00:00.000Z');
  utimesSync(join(passedDir(first), `${CODES}.jsonl`), 1000, 1000);
  writeIn(gatesDir(first), 'image-holds/one', 'this computer\'s own');
  const home = join(place, 'home');
  const lines: string[] = [];
  const say = (line: string): void => { lines.push(line); };
  return { place, first, second, commit, home, lines, say, pack: (from = first) => packRecords(from, { date: '2026-12-31', say }), unpack: (branch: string) => unpackRecords(second, branch, { claude: home, say }) };
}

describe('records carried from one computer\'s checkout to another through a branch', () => {
  it('are fetched, checked and counted in the other checkout, where a kept proof stands for the same code', async () => {
    const { first, second, commit, lines, pack, unpack } = await twoComputers();
    const tree = join(first, '..', 'tree');
    gitIn(first, 'worktree', 'add', '-q', '-b', 'side', tree);

    const branch = await pack(tree);

    expect(branch).toBe('carry/2026-12-31');
    expect(lines.at(-1)).toContain(`git push origin ${branch}`);
    expect(lines.join('\n')).toContain('koala-gates/image-holds');
    expect(gitIn(first, 'rev-list', '--count', branch)).toBe('1');
    expect(gitIn(tree, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(first, '.git', 'koala-carry'))).toBe(false);

    lines.length = 0;
    await unpack(branch);

    expect(proofsIn(proofStore(second))).toEqual(proofsIn(proofStore(first)));
    const history = historyOf(second, ['packages']);
    expect(chosenProofs(proofsIn(proofStore(second)), fileHashes(second, ['packages']), history.inHistory, history.everHeld).map((proof) => proof.test)).toEqual([TEST]);
    expect(timingsIn(timingRecordOf(second))).toEqual(timingsIn(timingRecordOf(first)));
    expect(readRecord(second, commit)?.failed).toMatchObject([{ script: 'lint' }]);
    expect(readFileSync(join(gatesDir(second), `${commit}.json`), 'utf8')).not.toContain(PRINTED);
    expect(statSync(join(passedDir(second), `${CODES}.jsonl`)).mtimeMs).toBe(1_000_000);
    expect(readdirSync(gatesDir(second)).sort()).toEqual([`${commit}.json`, 'passed', 'timings.jsonl']);
    expect(existsSync(join(second, '.git', 'koala-carry'))).toBe(false);
    expect(lines.join('\n')).toContain(`git push origin --delete ${branch}`);
  });

  it('join what the other computer already recorded, and the record two computers wrote differently stays as it is there, named', async () => {
    const { second, commit, lines, pack, unpack } = await twoComputers();
    const later = { ...proofOf(second, '2026-12-31T00:00:00.000Z'), passed: false };
    keepProofs(proofStore(second), [later], join(second, 'staged'));
    writeRecord(second, { commit, checks: ['its own'] });
    keepTimings(timingRecordOf(second), [took('2026-12-31T00:00:00.000Z', 'own')]);

    await unpack(await pack());

    expect(proofsIn(proofStore(second))).toEqual([later]);
    expect(readdirSync(join(proofStore(second), 'kept-by'))).toHaveLength(2);
    expect(timingsIn(timingRecordOf(second)).map((row) => row.name)).toEqual([TEST, 'own']);
    expect(readRecord(second, commit)).toEqual({ commit, checks: ['its own'] });
    expect(lines.join('\n')).toContain(`koala-gates/${commit}.json`);
  });

  it('bring Claude\'s notes only when asked, to the folder Claude reads for the checkout they land in, never over one that differs', async () => {
    const { place, first, second, home, lines, say, unpack } = await twoComputers();
    const from = join(place, 'from');
    const folder = (repo: string): string => join('projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
    writeIn(from, join(folder(first), 'memory', 'MEMORY.md'), 'carried');
    writeIn(from, join(folder(first), 'memory', 'new.md'), 'new');
    writeIn(from, join(folder(first), 's1.jsonl'), 'a transcript');
    writeIn(from, 'plans/s1-drafts/deep/plan.md', 'plan');
    writeIn(from, 'plans/s2-drafts/other.md', 'another project\'s');
    writeIn(home, join(folder(second), 'memory', 'MEMORY.md'), 'its own');

    await unpack(await packRecords(first, { date: '2026-12-31', notesOf: from, say }));

    expect(readFileSync(join(home, folder(second), 'memory', 'MEMORY.md'), 'utf8')).toBe('its own');
    expect(readFileSync(join(home, folder(second), 'memory', 'new.md'), 'utf8')).toBe('new');
    expect(readFileSync(join(home, 'plans/s1-drafts/deep/plan.md'), 'utf8')).toBe('plan');
    expect(readdirSync(join(home, 'plans'))).toEqual(['s1-drafts']);
    expect(existsSync(join(home, folder(second), 's1.jsonl'))).toBe(false);
    expect(lines.join('\n')).toContain('claude-notes/memory/MEMORY.md');
  });

  it('are refused, with nothing written, when a part is not in the branch, naming it', async () => {
    const { first, second, pack, unpack } = await twoComputers();
    const branch = await pack();
    const kept = gitIn(first, 'ls-tree', branch).split('\n').filter((line) => !line.includes('.part00'));
    writeIn(first, '../tree.txt', `${kept.join('\n')}\n`);
    const tree = await said('sh', '-c', 'git -C "$1" mktree < "$2"', 'sh', first, join(first, '..', 'tree.txt'));
    gitIn(first, 'branch', 'carry/cut', gitIn(first, 'commit-tree', '-m', 'cut', tree));

    await expect(unpack('carry/cut')).rejects.toThrow('koala-records.tar.zst.part00 is missing');
    await expect(unpack('main')).rejects.toThrow('main holds no manifest.json');
    expect(existsSync(proofStore(second))).toBe(false);
  });

  it('are not packed without zstd, which is named, and no branch is made', async () => {
    const { place, first, pack } = await twoComputers();
    const bin = join(place, 'bin');
    mkdirSync(bin);
    for (const program of ['git', 'tar', 'sh', 'flock', 'cat']) symlinkSync(await said('sh', '-c', `command -v ${program}`), join(bin, program));
    vi.stubEnv('PATH', bin);

    await expect(pack()).rejects.toThrow('zstd is not installed');

    vi.unstubAllEnvs();
    expect(gitIn(first, 'branch', '--list', 'carry/*')).toBe('');
  });
});
