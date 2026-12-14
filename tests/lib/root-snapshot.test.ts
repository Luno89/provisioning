import { describe, expect, it } from 'vitest';
import { filesOfInputs, rootSnapshotKey, snapshotVerdict, type RootInputs } from './root-snapshot.js';

const COMMIT = 'e918e954c39100000000000000000000000000aa';
const LATER = '0154135f1aaa00000000000000000000000000bb';
const plain: RootInputs = { env: {}, composeEnv: {}, backendEnv: {} };
const mailbox: RootInputs = { env: {}, composeEnv: { MAIL_RELAYHOST: '[127.0.0.1]:1025' }, backendEnv: {} };

const BOOTSTRAP_READS = ['scripts/root-node/bootstrap.sh', 'scripts/root-node/k3s.sh', 'apps/frontend/src/App.tsx'];
const tree = { 'scripts/root-node/bootstrap.sh': 'b1', 'scripts/root-node/k3s.sh': 'k1', 'apps/frontend/src/App.tsx': 'f1', 'tests/lib/world-a.ts': 'w1', 'docs/runbook.md': 'r1' };
const files = filesOfInputs(tree, BOOTSTRAP_READS);

describe('the key of a bootstrapped root\'s snapshot', () => {
  it('is the same for the same bootstrap files and inputs, whatever order they were given in', () => {
    const swapped: RootInputs = { env: {}, composeEnv: {}, backendEnv: { B: '2', A: '1' } };
    const reordered = Object.fromEntries(Object.entries(files).reverse());
    expect(rootSnapshotKey(files, { ...plain, backendEnv: { A: '1', B: '2' } })).toBe(rootSnapshotKey(reordered, swapped));
  });

  it('is the same for two commits that differ only in files bootstrap does not read', () => {
    const later = filesOfInputs({ ...tree, 'tests/lib/world-a.ts': 'w2', 'docs/runbook.md': 'r2' }, BOOTSTRAP_READS);
    expect(rootSnapshotKey(later, plain)).toBe(rootSnapshotKey(files, plain));
  });

  it('differs when a file bootstrap reads changes, and for other bootstrap inputs', () => {
    const key = rootSnapshotKey(files, plain);
    expect(rootSnapshotKey(filesOfInputs({ ...tree, 'scripts/root-node/k3s.sh': 'k2' }, BOOTSTRAP_READS), plain)).not.toBe(key);
    expect(rootSnapshotKey(files, mailbox)).not.toBe(key);
    expect(rootSnapshotKey(files, { ...plain, backendEnv: { WATCH_UNREACHABLE_MINUTES: '1' } })).not.toBe(key);
  });

  it('starts with the hash of the files alone, so snapshots of the same files with other inputs share it', () => {
    const [filesPart] = rootSnapshotKey(files, plain).split('-');
    expect(rootSnapshotKey(files, mailbox)).toMatch(new RegExp(`^${filesPart}-[0-9a-f]{12}$`));
  });

  it('refuses a file bootstrap reads that the commit does not hold', () => {
    expect(() => filesOfInputs({ 'scripts/root-node/bootstrap.sh': 'b1' }, BOOTSTRAP_READS)).toThrow('bootstrap reads scripts/root-node/k3s.sh, apps/frontend/src/App.tsx, which the commit under test does not hold');
  });
});

describe('whether a suite boots from a root\'s snapshot', () => {
  const identity = { privateKey: 'KEY', macs: { uplink: '52:54:00:00:00:01', lan: '52:54:00:00:00:02' } };
  const record = (commit: string, kept: Record<string, string>, inputs: RootInputs, at = '2026-12-05T23:00:00Z') => JSON.stringify({ commit, files: kept, inputs, setupCode: 'K-123', identity, at });

  it('boots from a snapshot of another commit whose bootstrap files and inputs are the same', () => {
    const later = filesOfInputs({ ...tree, 'tests/lib/world-a.ts': 'w2' }, BOOTSTRAP_READS);
    expect(snapshotVerdict(record(COMMIT, files, mailbox), later, mailbox, [])).toEqual({ use: { commit: COMMIT, files, inputs: mailbox, setupCode: 'K-123', identity, at: '2026-12-05T23:00:00Z' } });
  });

  it('bootstraps a new one when there is none yet', () => {
    expect(snapshotVerdict(undefined, files, plain, [])).toEqual({ rebuild: 'no root is bootstrapped yet' });
  });

  it('bootstraps a new one when a file bootstrap reads changed, naming it against the newest snapshot kept', () => {
    const changed = filesOfInputs({ ...tree, 'scripts/root-node/k3s.sh': 'k2' }, BOOTSTRAP_READS);
    const older = record(LATER, files, plain, '2026-12-01T00:00:00Z');
    const newest = record(COMMIT, files, plain, '2026-12-05T23:00:00Z');
    expect(snapshotVerdict(undefined, changed, plain, [older, newest])).toEqual({ rebuild: `bootstrap's inputs changed since the snapshot of ${COMMIT.slice(0, 12)}: scripts/root-node/k3s.sh changed` });
  });

  it('names files bootstrap reads that are new or gone, and counts past the first few', () => {
    const now = { ...files, 'a.sh': '1', 'b.sh': '2', 'c.sh': '3', 'd.sh': '4' };
    const kept = { ...files, 'gone.sh': '9' };
    expect(snapshotVerdict(undefined, now, plain, [record(COMMIT, kept, plain)])).toEqual({ rebuild: `bootstrap's inputs changed since the snapshot of ${COMMIT.slice(0, 12)}: a.sh is new, b.sh is new, c.sh is new, d.sh is new, gone.sh is gone` });
    const many = { ...now, 'e.sh': '5', 'f.sh': '6' };
    expect(snapshotVerdict(undefined, many, plain, [record(COMMIT, kept, plain)])).toEqual({ rebuild: `bootstrap's inputs changed since the snapshot of ${COMMIT.slice(0, 12)}: a.sh is new, b.sh is new, c.sh is new, d.sh is new, e.sh is new and 2 more` });
  });

  it('bootstraps a new one when the kept snapshot of the same files was made with other bootstrap inputs', () => {
    expect(snapshotVerdict(undefined, files, mailbox, [record(COMMIT, files, plain)])).toEqual({ rebuild: `the snapshot of ${COMMIT.slice(0, 12)} was bootstrapped with other inputs than this suite gives` });
  });

  it('bootstraps a new one when the newest snapshot kept was keyed by its commit, saying so', () => {
    const byCommit = JSON.stringify({ commit: COMMIT, inputs: plain, setupCode: 'K-123', identity, at: '2026-12-05T23:00:00Z' });
    expect(snapshotVerdict(undefined, files, plain, [byCommit])).toEqual({ rebuild: `the snapshot of ${COMMIT.slice(0, 12)} was keyed by its commit, not by the files bootstrap reads` });
  });

  it('refuses when the cache keeps a snapshot of the same files and inputs under another key', () => {
    expect(() => snapshotVerdict(undefined, files, plain, [record(COMMIT, files, plain)])).toThrow(`the snapshot of ${COMMIT.slice(0, 12)} has the same bootstrap files and inputs but is kept under another key, so the key is not made from them alone`);
  });

  it('bootstraps a new one when the record under its key holds other files or inputs than the key says', () => {
    const changed = filesOfInputs({ ...tree, 'scripts/root-node/k3s.sh': 'k2' }, BOOTSTRAP_READS);
    expect(snapshotVerdict(record(COMMIT, files, plain), changed, plain, [])).toEqual({ rebuild: `bootstrap's inputs changed since the snapshot of ${COMMIT.slice(0, 12)}: scripts/root-node/k3s.sh changed` });
    expect(snapshotVerdict(record(COMMIT, files, plain), files, mailbox, [])).toEqual({ rebuild: `the snapshot of ${COMMIT.slice(0, 12)} was bootstrapped with other inputs than this suite gives` });
  });

  it('refuses, saying why, when its record cannot be read or names no commit, files or setup code', () => {
    expect(() => snapshotVerdict('{"commit":', files, plain, [])).toThrow(/^the root snapshot's record cannot be read, so which commit it is cannot be told: /);
    expect(() => snapshotVerdict(JSON.stringify({ files, inputs: plain, setupCode: 'K', identity }), files, plain, [])).toThrow('the root snapshot\'s record names no commit, so which commit it is cannot be told');
    expect(() => snapshotVerdict(JSON.stringify({ commit: COMMIT, inputs: plain, setupCode: 'K', identity }), files, plain, [])).toThrow('the root snapshot\'s record names no files bootstrap read, so whether it fits the commit under test cannot be told');
    expect(() => snapshotVerdict(JSON.stringify({ commit: COMMIT, files, inputs: plain, identity }), files, plain, [])).toThrow('the root snapshot\'s record names no setup code, so its root cannot be signed up to');
    expect(() => snapshotVerdict(JSON.stringify({ commit: COMMIT, files, inputs: plain, setupCode: 'K' }), files, plain, [])).toThrow('the root snapshot\'s record keeps no key or network addresses of the root it was made from, so a copy of it cannot be reached');
    expect(() => snapshotVerdict(undefined, files, plain, ['{"commit":'])).toThrow(/^the root snapshot's record cannot be read, so which commit it is cannot be told: /);
  });
});
