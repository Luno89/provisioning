import { describe, expect, it, vi } from 'vitest';
import { guardedLetGo, worldProblems, worldRecordFrom, type WorldLooks, type WorldRecord } from './world-a.js';

const vm = (name: string) => ({ name, workDir: `/runs/1/vms/${name}`, port: 2222, k3sApiPort: 6443, username: 'koala', monitorPath: `/runs/1/vms/${name}.monitor` });

const record: WorldRecord = {
  holder: 4242,
  k3sUrl: 'http://10.0.2.2:39001',
  root: { vm: vm('world-a-root-x'), tlsPort: 8443, lanPort: 4100, ca: '/runs/1/world-a-root-x-ca.crt', setupCode: 'SETUP-1' },
  owner: { email: 'world-a-x@example.com', password: 'secret' },
  mailbox: { api: 'http://127.0.0.1:41000' },
  koala: { name: 'wx', id: 'inst-1', vm: vm('world-a-koala-x'), joined: 'helm v3.17.0 installed', bundle: 'a'.repeat(64), backendEnv: '[]', headscaleUsers: ['platform-owner'] },
};

const healthy: WorldLooks = {
  root: { seen: { state: 'ready' } },
  ownerSignIn: { seen: true },
  koala: { seen: 'ready' },
  koalaSignIn: { seen: true },
  apps: { seen: [] },
  nested: { seen: false },
  benchEnabled: { seen: false },
  bundle: { seen: 'a'.repeat(64) },
  backendEnv: { seen: '[]' },
  headscaleUsers: { seen: ['platform-owner'] },
  backupLeftovers: { seen: [] },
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
  const expected = { bundle: 'a'.repeat(64), backendEnv: '[]', headscaleUsers: ['platform-owner'] };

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

  it('names what a suite left on the Koala or root: apps, nested addresses, idle bench enabled, another agent bundle, changed backend env, extra Headscale users, and backup files', () => {
    expect(worldProblems({
      ...healthy,
      apps: { seen: ['books'] },
      nested: { seen: true },
      benchEnabled: { seen: true },
      bundle: { seen: 'b'.repeat(64) },
      backendEnv: { seen: '[{"name":"WATCH_UNREACHABLE_MINUTES","value":"1"}]' },
      headscaleUsers: { seen: ['platform-owner', 'mesh-live-other-1'] },
      backupLeftovers: { seen: ['/var/lib/koala-backup/root-metrics-live'] },
    }, expected)).toEqual([
      'the owner\'s Koala still runs books',
      'the owner\'s Koala still gives its apps nested addresses',
      'the owner\'s Koala has idle bench enabled',
      `the owner's Koala serves the agent bundle ${'b'.repeat(12)}, not ${'a'.repeat(12)}, the one it served when world A was built`,
      'instance-backend\'s env is [{"name":"WATCH_UNREACHABLE_MINUTES","value":"1"}], not [] as world A was built with',
      'root\'s Headscale still holds extra users: mesh-live-other-1',
      'root still holds test backup files: /var/lib/koala-backup/root-metrics-live',
    ]);
  });

  it('names every look that could not be made, with why', () => {
    expect(worldProblems({
      ...healthy,
      apps: { failed: 'a' },
      nested: { failed: 'b' },
      benchEnabled: { failed: 'e' },
      bundle: { failed: 'c' },
      backendEnv: { failed: 'd' },
      headscaleUsers: { failed: 'f' },
      backupLeftovers: { failed: 'g' },
    }, expected)).toEqual([
      'the owner\'s apps cannot be listed: a',
      'the owner\'s addresses cannot be read: b',
      'the owner\'s idle bench setting cannot be read: e',
      'the agent bundle the Koala serves cannot be read: c',
      'instance-backend\'s env cannot be read: d',
      'root\'s Headscale users cannot be listed: f',
      'root\'s backup folder cannot be checked: g',
    ]);
  });

  it('refuses to destroy a shared VM held by world A, while letting a suite destroy VMs it created itself', async () => {
    const shared = { state: vm('world-a-koala'), destroy: vi.fn(async () => undefined) };
    const own = { state: vm('mesh-other'), destroy: vi.fn(async () => undefined) };
    const vms = [shared, own];
    const letGo = guardedLetGo(vms, new Set([shared]));
    await expect(letGo(shared)).rejects.toThrow(/refusing to destroy world A's shared VM world-a-koala/);
    expect(shared.destroy).not.toHaveBeenCalled();
    await letGo(own);
    expect(own.destroy).toHaveBeenCalledOnce();
    expect(vms).toEqual([shared]);
  });
});
