import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DependencyDownError } from '../../../platform/lib/dependencies.js';
import { DependencyStates } from '../../../platform/services/DependencyStates.js';
import { BackupTargetRefusal, type BackupPlace, type MadeBackup } from '../../lib/backup-targets.js';
import { matching } from '../../../platform/lib/test-matchers.js';
import { FAKE_OVH_KEYS, fakeOvh, type FakeOvhState } from '../fake-ovh.js';
import type { FetchLike } from '../OvhClient.js';
import { BackupTargets } from './BackupTargets.js';

const ACCOUNT = { ...FAKE_OVH_KEYS, subsidiary: 'AU' };

describe('OVHcloud Object Storage as the place root\'s backups go', () => {
  let ovh: { fetch: FetchLike; state: FakeOvhState };
  let checked: { place: BackupPlace; accessKeyId: string }[];
  let s3Says: { ok: true } | { refused: string };
  let accounts: Record<string, typeof ACCOUNT | undefined>;
  let states: DependencyStates;
  let ovhDown: boolean;
  let s3Down: boolean;

  const lost = (): Error => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

  const target = () => new BackupTargets({
    credentials: { ovhAccountOf: async (ownerId) => accounts[ownerId] },
    fetchImpl: async (input, init) => { if (ovhDown) throw lost(); return ovh.fetch(input, init); },
    checkBucketKeys: async (place, credentials) => {
      if (s3Down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      checked.push({ place, accessKeyId: credentials.accessKeyId });
      return s3Says;
    },
    reporter: states,
  }).named('ovh');

  beforeEach(() => {
    ovh = fakeOvh();
    checked = [];
    s3Says = { ok: true };
    accounts = { op: ACCOUNT };
    states = new DependencyStates({ process: 'worker-host', described: ['ovhcloud', 'ovh-object-storage'], log: () => undefined });
    ovhDown = false;
    s3Down = false;
  });

  afterEach(() => { states.stop(); });

  it('is in the registry under the order\'s provider, and the registry refuses a target it does not know', () => {
    expect(target()).toMatchObject({ name: 'ovh', label: 'OVHcloud Object Storage' });
    expect(() => new BackupTargets({ credentials: { ovhAccountOf: async () => undefined }, checkBucketKeys: async () => ({ ok: true }), reporter: states }).named('elsewhere')).toThrow(/no backup target named elsewhere/);
  });

  it('makes a bucket in the first region offering S3, owned by a user of its own with keys for it alone', async () => {
    const made = await target().create('op', 'root-order-1');
    expect(made).toEqual({
      target: 'ovh',
      place: { endpoint: 'https://s3.gra.io.cloud.ovh.net/', region: 'gra', bucket: 'koala-backups-root-order-1' },
      credentials: { accessKeyId: 'access-1', secretAccessKey: 'secret-1' },
      held: { project: 'project-a', user: '1', region: 'GRA' },
    });
    expect(ovh.state.cloud.users).toEqual([{ id: 1, description: 'Koala backups: root-order-1', role: 'objectstore_operator' }]);
    expect(ovh.state.cloud.buckets).toEqual([{ region: 'GRA', name: 'koala-backups-root-order-1', ownerId: 1 }]);
    expect(ovh.state.cloud.policies).toEqual([{ bucket: 'koala-backups-root-order-1', user: '1', roleName: 'readWrite', objectKey: '*' }]);
  });

  it('checks the bucket over S3 with the keys it made, and a bucket S3 refuses them for is refused for good with S3\'s reason', async () => {
    const made = await target().create('op', 'root-order-1');
    await target().check(made);
    expect(checked).toEqual([{ place: made.place, accessKeyId: 'access-1' }]);
    s3Says = { refused: 'https://s3.gra.io.cloud.ovh.net/ refused these keys for koala-backups-root-order-1: InvalidAccessKeyId' };
    await expect(target().check(made)).rejects.toMatchObject({ waits: false, message: matching(/InvalidAccessKeyId/) });
  });

  it('waits on the person while their OVHcloud keys or a Public Cloud project are missing, saying what to do', async () => {
    accounts = {};
    await expect(target().create('op', 'root-order-1')).rejects.toMatchObject({ waits: true, message: matching(/Add your OVHcloud keys/) });
    accounts = { op: ACCOUNT };
    ovh.state.cloud.projects = [];
    const refused = await target().create('op', 'root-order-1').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(BackupTargetRefusal);
    expect(refused).toMatchObject({ waits: true, message: matching(/no Public Cloud project/) });
    expect(ovh.state.cloud.users).toEqual([]);
  });

  it('refuses for good when no region offers S3, and takes back the user it made when OVHcloud refuses the bucket', async () => {
    ovh.state.cloud.regions = { SYD: [{ name: 'instance', status: 'UP', endpoint: 'https://compute.syd' }] };
    await expect(target().create('op', 'root-order-1')).rejects.toMatchObject({ waits: false, message: matching(/no region .* S3/) });
    ovh.state.cloud.regions = fakeOvh().state.cloud.regions;
    ovh.state.cloud.bucketRefusal = { status: 409, message: 'bucket name already taken' };
    await expect(target().create('op', 'root-order-1')).rejects.toMatchObject({ waits: false, message: matching(/bucket name already taken/) });
    expect(ovh.state.cloud.users).toEqual([]);
  });

  it('removes the bucket and its user, and a second removal finds nothing left to remove', async () => {
    const made: MadeBackup = await target().create('op', 'root-order-1');
    await target().remove('op', made);
    expect(ovh.state.cloud.buckets).toEqual([]);
    expect(ovh.state.cloud.users).toEqual([]);
    await target().remove('op', made);
  });

  it('tells whether OVHcloud\'s API and its Object Storage answer, and a caller of one that does not gets its state, never another place', async () => {
    ovhDown = true;
    const refused = await target().create('op', 'root-order-1').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DependencyDownError);
    expect(refused).toMatchObject({ status: 503, dependency: 'ovhcloud', message: matching(/^OVHcloud's API isn't answering since/) });
    expect(states.stateOf('ovhcloud').state).toBe('down');
    ovhDown = false;
    const made = await target().create('op', 'root-order-1');
    expect(states.stateOf('ovhcloud').state).toBe('answering');
    s3Down = true;
    await expect(target().check(made)).rejects.toMatchObject({ status: 503, dependency: 'ovh-object-storage' });
    expect(states.stateOf('ovh-object-storage').state).toBe('down');
    s3Down = false;
    s3Says = { refused: 'https://s3.gra.io.cloud.ovh.net/ refused these keys for koala-backups-root-order-1: AccessDenied' };
    await expect(target().check(made)).rejects.toBeInstanceOf(BackupTargetRefusal);
    expect(states.stateOf('ovh-object-storage').state).toBe('answering');
  });
});

