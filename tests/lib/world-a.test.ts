import { describe, expect, it } from 'vitest';
import { worldProblems, worldRecordFrom, type WorldLooks, type WorldRecord } from './world-a.js';

const vm = (name: string) => ({ name, workDir: `/runs/1/vms/${name}`, port: 2222, k3sApiPort: 6443, username: 'koala', monitorPath: `/runs/1/vms/${name}.monitor` });

const record: WorldRecord = {
  holder: 4242,
  k3sUrl: 'http://10.0.2.2:39001',
  root: { vm: vm('world-a-root-x'), tlsPort: 8443, lanPort: 4100, ca: '/runs/1/world-a-root-x-ca.crt', setupCode: 'SETUP-1' },
  owner: { email: 'world-a-x@example.com', password: 'secret' },
  mailbox: { api: 'http://127.0.0.1:41000' },
  koala: { name: 'wx', id: 'inst-1', vm: vm('world-a-koala-x'), joined: 'helm v3.17.0 installed', bundle: 'a'.repeat(64), backendEnv: '[]' },
};

const healthy: WorldLooks = {
  root: { seen: { state: 'ready' } },
  ownerSignIn: { seen: true },
  koala: { seen: 'ready' },
  koalaSignIn: { seen: true },
  apps: { seen: [] },
  nested: { seen: false },
  bundle: { seen: 'a'.repeat(64) },
  backendEnv: { seen: '[]' },
};

describe('world A\'s record, handed to the suites that attach to it', () => {
  it('reads back what the world that wrote it holds', () => {
    expect(worldRecordFrom(JSON.stringify(record))).toEqual(record);
  });

  it('refuses a record missing what a suite reaches the world by, naming every piece missing', () => {
    const { ca: _ca, ...root } = record.root;
    const { bundle: _bundle, ...koala } = record.koala;
    expect(() => worldRecordFrom(JSON.stringify({ ...record, root, koala }))).toThrow(/root\.ca.*koala\.bundle/);
    expect(() => worldRecordFrom(JSON.stringify({ ...record, koala: { ...record.koala, vm: { ...record.koala.vm, workDir: 3 } } }))).toThrow(/koala\.vm\.workDir/);
  });

  it('refuses a record that is not JSON, saying so', () => {
    expect(() => worldRecordFrom('{"holder":')).toThrow(/world A's record cannot be read/);
  });
});

describe('the check between world A\'s suites', () => {
  const expected = { bundle: 'a'.repeat(64), backendEnv: '[]' };

  it('finds nothing wrong with a world as the next suite expects it', () => {
    expect(worldProblems(healthy, expected)).toEqual([]);
  });

  it('names root not saying it is ready, with what it waits on, or why its readiness could not be read', () => {
    expect(worldProblems({ ...healthy, root: { seen: { state: 'waiting', on: 'this Koala\'s own cluster (Kubernetes), down since 2026-12-07T19:34:53.000Z' } } }, expected))
      .toEqual(['root is not ready: it waits on this Koala\'s own cluster (Kubernetes), down since 2026-12-07T19:34:53.000Z']);
    expect(worldProblems({ ...healthy, root: { seen: { state: 'hopeless', reason: 'it answered 404, which says nothing of whether it is ready' } } }, expected))
      .toEqual(['root is not ready: it answered 404, which says nothing of whether it is ready']);
    expect(worldProblems({ ...healthy, root: { failed: 'ECONNREFUSED' } }, expected)).toEqual(['root\'s readiness cannot be read: ECONNREFUSED']);
  });

  it('names an owner who cannot sign in, at root or on their Koala', () => {
    expect(worldProblems({ ...healthy, ownerSignIn: { failed: 'root answered 500' } }, expected)).toEqual(['the owner cannot sign in at root: root answered 500']);
    expect(worldProblems({ ...healthy, koalaSignIn: { failed: 'the Koala answered 401' } }, expected)).toEqual(['the owner is not signed in to their Koala through root: the Koala answered 401']);
  });

  it('names a Koala that is not ready', () => {
    expect(worldProblems({ ...healthy, koala: { seen: 'installing' } }, expected)).toEqual(['the owner\'s Koala is installing, not ready']);
    expect(worldProblems({ ...healthy, koala: { failed: 'root has no instance for the owner' } }, expected)).toEqual(['the owner\'s Koala cannot be looked at: root has no instance for the owner']);
  });

  it('names what a suite left on the Koala: apps, nested addresses, another agent bundle, and the backend\'s env changed', () => {
    expect(worldProblems({ ...healthy, apps: { seen: ['books'] }, nested: { seen: true }, bundle: { seen: 'b'.repeat(64) }, backendEnv: { seen: '[{"name":"WATCH_UNREACHABLE_MINUTES","value":"1"}]' } }, expected)).toEqual([
      'the owner\'s Koala still runs books',
      'the owner\'s Koala still gives its apps nested addresses',
      `the owner's Koala serves the agent bundle ${'b'.repeat(12)}, not ${'a'.repeat(12)}, the one it served when world A was built`,
      'instance-backend\'s env is [{"name":"WATCH_UNREACHABLE_MINUTES","value":"1"}], not [] as world A was built with',
    ]);
  });

  it('names every look that could not be made, with why', () => {
    expect(worldProblems({ ...healthy, apps: { failed: 'a' }, nested: { failed: 'b' }, bundle: { failed: 'c' }, backendEnv: { failed: 'd' } }, expected)).toEqual([
      'the owner\'s apps cannot be listed: a',
      'the owner\'s addresses cannot be read: b',
      'the agent bundle the Koala serves cannot be read: c',
      'instance-backend\'s env cannot be read: d',
    ]);
  });
});
