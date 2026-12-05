import { describe, expect, it } from 'vitest';
import { lockHolder, rootSnapshotKey, snapshotVerdict, type RootInputs } from './root-snapshot.js';

const COMMIT = 'e918e954c39100000000000000000000000000aa';
const plain: RootInputs = { env: {}, composeEnv: {}, backendEnv: {} };
const mailbox: RootInputs = { env: {}, composeEnv: { MAIL_RELAYHOST: '[127.0.0.1]:1025' }, backendEnv: {} };

describe('the key of a bootstrapped root\'s snapshot', () => {
  it('is the same for the same commit and bootstrap inputs, whatever order they were given in', () => {
    const swapped: RootInputs = { env: {}, composeEnv: {}, backendEnv: { B: '2', A: '1' } };
    expect(rootSnapshotKey(COMMIT, { ...plain, backendEnv: { A: '1', B: '2' } })).toBe(rootSnapshotKey(COMMIT, swapped));
  });

  it('differs for another commit, and for other bootstrap inputs', () => {
    const key = rootSnapshotKey(COMMIT, plain);
    expect(rootSnapshotKey(`${COMMIT.slice(0, -2)}bb`, plain)).not.toBe(key);
    expect(rootSnapshotKey(COMMIT, mailbox)).not.toBe(key);
    expect(rootSnapshotKey(COMMIT, { ...plain, backendEnv: { WATCH_UNREACHABLE_MINUTES: '1' } })).not.toBe(key);
  });

  it('starts with the commit it was bootstrapped from, so its file says which', () => {
    expect(rootSnapshotKey(COMMIT, plain)).toMatch(/^e918e954c391-[0-9a-f]{12}$/);
  });
});

describe('whether a suite boots from a root\'s snapshot', () => {
  const identity = { privateKey: 'KEY', macs: { uplink: '52:54:00:00:00:01', lan: '52:54:00:00:00:02' } };
  const record = (commit: string, inputs: RootInputs) => JSON.stringify({ commit, inputs, setupCode: 'K-123', identity, at: '2026-12-05T23:00:00Z' });

  it('boots from it when it was bootstrapped from the commit under test with the same inputs', () => {
    expect(snapshotVerdict(record(COMMIT, mailbox), COMMIT, mailbox)).toEqual({ use: { commit: COMMIT, inputs: mailbox, setupCode: 'K-123', identity, at: '2026-12-05T23:00:00Z' } });
  });

  it('bootstraps a new one when there is none yet', () => {
    expect(snapshotVerdict(undefined, COMMIT, plain)).toEqual({ rebuild: 'no root is bootstrapped yet for this commit' });
  });

  it('bootstraps a new one when it was made from another commit, naming both', () => {
    expect(snapshotVerdict(record('0154135f1aaa', plain), COMMIT, plain)).toEqual({ rebuild: `the snapshot is of 0154135f1aaa, not ${COMMIT}, the commit under test` });
  });

  it('bootstraps a new one when it was made with other bootstrap inputs', () => {
    expect(snapshotVerdict(record(COMMIT, plain), COMMIT, mailbox)).toEqual({ rebuild: 'the snapshot was bootstrapped with other inputs than this suite gives' });
  });

  it('refuses, saying why, when its record cannot be read or names no commit or setup code', () => {
    expect(() => snapshotVerdict('{"commit":', COMMIT, plain)).toThrow(/^the root snapshot's record cannot be read, so which commit it is cannot be told: /);
    expect(() => snapshotVerdict(JSON.stringify({ inputs: plain, setupCode: 'K' }), COMMIT, plain)).toThrow('the root snapshot\'s record names no commit, so which commit it is cannot be told');
    expect(() => snapshotVerdict(JSON.stringify({ commit: COMMIT, inputs: plain, identity }), COMMIT, plain)).toThrow('the root snapshot\'s record names no setup code, so its root cannot be signed up to');
    expect(() => snapshotVerdict(JSON.stringify({ commit: COMMIT, inputs: plain, setupCode: 'K' }), COMMIT, plain)).toThrow('the root snapshot\'s record keeps no key or network addresses of the root it was made from, so a copy of it cannot be reached');
  });
});

describe('who holds the lock on bootstrapping a root\'s snapshot', () => {
  it('is the process named in it while that process runs, and nobody once it has gone or when nothing holds it', () => {
    const running = (pid: number) => pid === 4242;
    expect(lockHolder('4242', running)).toBe(4242);
    expect(lockHolder('5151', running)).toBeUndefined();
    expect(lockHolder(undefined, running)).toBeUndefined();
    expect(lockHolder('not a pid', running)).toBeUndefined();
  });
});
