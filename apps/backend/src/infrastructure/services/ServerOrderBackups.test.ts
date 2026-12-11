import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DependencyStates } from '../../platform/services/DependencyStates.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { ServerOrder } from '../lib/server-orders.js';
import { deliveredOrder } from '../testing/server-order-fixture.js';
import { containing, matching } from '../../platform/lib/test-matchers.js';
import { BackupTargets } from './backup/BackupTargets.js';
import { fakeCloudflare, fakePorkbun } from './dns/fake-dns.js';
import { FAKE_OVH_KEYS, fakeOvh, type FakeOvhState } from './fake-ovh.js';
import type { FetchLike } from './OvhClient.js';
import { ServerOrderService, type BootstrapSsh } from './ServerOrderService.js';

const KEY = 'server-order-backups-key';
const BACKED_UP = '  ✅ backed up to s3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-order-1: snapshot 4f2a9c1e at 2026-12-11T10:00:00.000Z';

describe('setting up root\'s backups as part of its order', () => {
  let db: Database;
  let ovh: { fetch: FetchLike; state: FakeOvhState };
  let s3Says: { ok: true } | { refused: string };
  let scripts: string[];
  let says: { lines: string[]; code: number };

  const cf = fakeCloudflare(['nowrinkles.dev']);
  const pb = fakePorkbun(['nowrinkles.app']);

  const order = (extra: Partial<ServerOrder> = {}): ServerOrder => deliveredOrder(KEY, { state: 'ready', release: 'v2026.12.10', ...extra });

  const ssh: BootstrapSsh = {
    installer: 'echo installer',
    run: async (_target, script, onLine) => { scripts.push(script); says.lines.forEach(onLine); return says.code; },
    read: async () => '',
  };

  const service = () => new ServerOrderService({
    store: db.infrastructure,
    dataKey: KEY,
    credentials: {
      ovhAccountOf: async () => ({ ...FAKE_OVH_KEYS, subsidiary: 'AU' }),
      dnsCredentialsOf: async (_owner, provider) => ({ cloudflare: cf.good, porkbun: pb.good })[provider as 'cloudflare' | 'porkbun'],
    },
    backupTargets: new BackupTargets({
      credentials: { ovhAccountOf: async () => ({ ...FAKE_OVH_KEYS, subsidiary: 'AU' }) },
      fetchImpl: ovh.fetch,
      checkBucketKeys: async () => s3Says,
      reporter: states,
    }),
  });

  const stored = async (): Promise<ServerOrder> => (await db.infrastructure.getServerOrder('order-1'))!;

  let states: DependencyStates;
  beforeEach(() => { states = new DependencyStates({ process: 'worker-host', described: ['ovhcloud', 'ovh-object-storage'], log: () => undefined }); });
  afterEach(() => { states.stop(); });

  beforeEach(async () => {
    db = memoryDatabase();
    ovh = fakeOvh();
    s3Says = { ok: true };
    scripts = [];
    says = { lines: ['  ✅ made the backup repository', BACKED_UP], code: 0 };
    await db.infrastructure.saveServerOrder(order());
  });

  it('says backups come next as soon as root is ready', async () => {
    await db.infrastructure.saveServerOrder(order({ state: 'bootstrapping' }));
    await service().ready('order-1', undefined, 'v2026.12.10');
    expect((await service().get('op', 'order-1')).backups).toMatchObject({ state: 'making', said: matching(/backups/i) });
  });

  it('makes a bucket, checks its keys, writes root\'s backup settings over SSH, starts the timers and makes the first backup', async () => {
    expect(await service().provisionBackups('order-1', ssh)).toEqual({ done: true });
    expect(ovh.state.cloud.buckets).toEqual([{ region: 'GRA', name: 'koala-backups-root-order-1', ownerId: 1 }]);
    const script = scripts[0]!;
    const password = /^BACKUP_PASSWORD=([0-9a-f]{64})$/m.exec(script)?.[1];
    expect(password).toBeDefined();
    expect(script).toContain('BACKUP_REPOSITORY=s3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-order-1\n');
    expect(script).toContain('AWS_ACCESS_KEY_ID=access-1\n');
    expect(script).toContain('AWS_SECRET_ACCESS_KEY=secret-1\n');
    expect(script).toMatch(/\/etc\/koala\/backup\.env/);
    expect(script.indexOf('units.sh')).toBeLessThan(script.indexOf('backup.sh'));
    const view = await service().get('op', 'order-1');
    expect(view.backups).toMatchObject({ state: 'on', repository: 's3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-order-1', said: containing('4f2a9c1e') });
    const seen = JSON.stringify(view);
    expect(seen).not.toContain(password);
    expect(seen).not.toContain('secret-1');
    expect(seen).not.toContain('backupSecrets');
    expect(JSON.stringify(await stored())).not.toContain(password);
  });

  it('leaves a lost SSH connection to be tried again, and makes the bucket once however often the step is tried', async () => {
    says = { lines: [], code: 255 };
    await expect(service().provisionBackups('order-1', ssh)).rejects.toThrow(/SSH connection/);
    says = { lines: [BACKED_UP], code: 0 };
    await service().provisionBackups('order-1', ssh);
    expect(ovh.state.cloud.buckets).toHaveLength(1);
    expect(ovh.state.cloud.users).toHaveLength(1);
    expect(new Set(scripts.map((script) => /^BACKUP_PASSWORD=(.+)$/m.exec(script)?.[1])).size).toBe(1);
  });

  it('waits, saying what to do, while the OVHcloud account has no Public Cloud project, and carries on once it has one', async () => {
    ovh.state.cloud.projects = [];
    expect(await service().provisionBackups('order-1', ssh)).toEqual({ done: false });
    expect((await service().get('op', 'order-1')).backups).toMatchObject({ state: 'waiting', said: matching(/no Public Cloud project/) });
    expect(scripts).toEqual([]);
    ovh.state.cloud.projects = ['project-a'];
    expect(await service().provisionBackups('order-1', ssh)).toEqual({ done: true });
    expect((await service().get('op', 'order-1')).backups?.state).toBe('on');
  });

  it('records a target that refuses for good with why, writes nothing on root, and lets the install go on', async () => {
    s3Says = { refused: 'https://s3.gra.io.cloud.ovh.net/ refused these keys for koala-backups-root-order-1: AccessDenied' };
    expect(await service().provisionBackups('order-1', ssh)).toEqual({ done: true });
    expect((await service().get('op', 'order-1')).backups).toMatchObject({ state: 'refused', said: containing('AccessDenied') });
    expect(scripts).toEqual([]);
  });

  it('records a first backup that failed on root with its exit and its lines, never the password', async () => {
    says = { lines: ['  ❌ restic could not open the backup repository'], code: 1 };
    expect(await service().provisionBackups('order-1', ssh)).toEqual({ done: true });
    const view = await service().get('op', 'order-1');
    expect(view.backups).toMatchObject({ state: 'refused', said: matching(/first backup .* ended with 1/) });
    expect(view.log?.join('\n')).toContain('restic could not open the backup repository');
  });

  it('leaves backups that are already on alone', async () => {
    await service().provisionBackups('order-1', ssh);
    await service().provisionBackups('order-1', ssh);
    expect(scripts).toHaveLength(1);
  });

  it('tries again on the person\'s ask only while backups wait on them, and says it is trying', async () => {
    const asked: string[] = [];
    const asking = new ServerOrderService({ store: db.infrastructure, dataKey: KEY, credentials: { ovhAccountOf: async () => undefined, dnsCredentialsOf: async () => undefined }, signalOrder: async (workflowId, signal) => { asked.push(`${signal} ${workflowId}`); } });
    await expect(asking.backupsAgain('op', 'order-1')).rejects.toMatchObject({ status: 409 });
    await db.infrastructure.patchServerOrder('order-1', { workflowId: 'root-node-order-1', backups: { state: 'waiting', said: 'no Public Cloud project', at: 'x' } });
    await expect(asking.backupsAgain('someone-else', 'order-1')).rejects.toMatchObject({ status: 404 });
    expect((await asking.backupsAgain('op', 'order-1')).backups).toMatchObject({ state: 'making', said: containing('again') });
    expect(asked).toEqual(['backupsAgain root-node-order-1']);
  });
});

