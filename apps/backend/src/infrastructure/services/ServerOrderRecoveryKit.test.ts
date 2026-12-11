import { beforeEach, describe, expect, it } from 'vitest';
import { encryptValue, IRREPLACEABLE_ROOT_SETTINGS } from '../../platform/index.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { RECOVERY_KIT_FORMAT, type RecoveryKit, type ServerOrder } from '../lib/server-orders.js';
import { deliveredOrder } from '../testing/server-order-fixture.js';
import { matching } from '../../platform/lib/test-matchers.js';
import { ServerOrderProblem, ServerOrderService, type BootstrapSsh } from './ServerOrderService.js';

const KEY = 'server-order-kit-key';
const ENV = 'DATA_KEY=data-key-0123456789abcdef0123456789abcdef\nPAYLOAD_KEY=payload-key-0123456789abcdef0123456789\nROOT_IDENTITY_KEY=aWRlbnRpdHk=\nROOT_APP_SIGNING_KEY=c2lnbmluZw==\n';
const BACKUP = { BACKUP_REPOSITORY: 's3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-order-1', BACKUP_PASSWORD: 'p'.repeat(64), AWS_ACCESS_KEY_ID: 'access-1', AWS_SECRET_ACCESS_KEY: 'secret-1' };
const MADE = { target: 'ovh', place: { endpoint: 'https://s3.gra.io.cloud.ovh.net/', region: 'gra', bucket: 'koala-backups-root-order-1' }, credentials: { accessKeyId: 'access-1', secretAccessKey: 'secret-1' }, held: { project: 'project-a', user: '1', region: 'GRA' } };

describe('root\'s recovery kit, kept on its order', () => {
  let db: Database;
  let env: string;
  let commands: string[];
  let now: Date;

  const ssh: BootstrapSsh = {
    installer: 'echo installer',
    run: async () => 0,
    read: async (_target, command) => { commands.push(command); return env; },
  };

  const order = (extra: Partial<ServerOrder> = {}): ServerOrder => deliveredOrder(KEY, {
    state: 'ready', release: 'v2026.12.10',
    backups: { state: 'on', said: 'Backups are on', at: '2026-12-11T10:00:00.000Z', repository: BACKUP.BACKUP_REPOSITORY },
    backupSecrets: encryptValue(JSON.stringify({ made: MADE, password: BACKUP.BACKUP_PASSWORD }), KEY),
    ...extra,
  });

  const service = () => new ServerOrderService({
    store: db.infrastructure,
    dataKey: KEY,
    credentials: { ovhAccountOf: async () => undefined, dnsCredentialsOf: async () => undefined },
    now: () => now,
  });

  beforeEach(async () => {
    db = memoryDatabase();
    env = ENV;
    commands = [];
    now = new Date('2026-12-11T10:05:00.000Z');
    await db.infrastructure.saveServerOrder(order());
  });

  it('reads only the irreplaceable settings from root over SSH and seals them with the backup settings in one versioned kit', async () => {
    await service().makeRecoveryKit('order-1', ssh);
    expect(commands).toHaveLength(1);
    for (const name of IRREPLACEABLE_ROOT_SETTINGS) expect(commands[0]).toContain(name);
    const stored = await db.infrastructure.getServerOrder('order-1');
    expect(stored?.sealedRecoveryKit).toMatch(/^v2:/);
    expect(stored?.sealedRecoveryKit).not.toContain('data-key');
    const view = await service().get('op', 'order-1');
    expect(view).toMatchObject({ recoveryKit: 'not-downloaded', recoveryKitMadeAt: '2026-12-11T10:05:00.000Z' });
    expect(JSON.stringify(view)).not.toMatch(/data-key|secret-1|pppppppp/);
    const kit = await service().recoveryKit('op', 'order-1');
    expect(kit.fileName).toBe('koala-recovery-kit-nowrinkles.dev-2026-12-11.json');
    expect(JSON.parse(kit.text)).toEqual({
      format: RECOVERY_KIT_FORMAT,
      version: 1,
      domain: 'nowrinkles.dev',
      release: 'v2026.12.10',
      madeAt: '2026-12-11T10:05:00.000Z',
      settings: {
        DATA_KEY: 'data-key-0123456789abcdef0123456789abcdef',
        PAYLOAD_KEY: 'payload-key-0123456789abcdef0123456789',
        ROOT_IDENTITY_KEY: 'aWRlbnRpdHk=',
        ROOT_APP_SIGNING_KEY: 'c2lnbmluZw==',
      },
      backup: BACKUP,
    });
  });

  it('says the kit was downloaded once it was, and gives it again on asking', async () => {
    await service().makeRecoveryKit('order-1', ssh);
    now = new Date('2026-12-11T11:00:00.000Z');
    await service().recoveryKit('op', 'order-1');
    expect(await service().get('op', 'order-1')).toMatchObject({ recoveryKit: 'downloaded', recoveryKitDownloadedAt: '2026-12-11T11:00:00.000Z' });
    now = new Date('2026-12-12T11:00:00.000Z');
    expect((JSON.parse((await service().recoveryKit('op', 'order-1')).text) as RecoveryKit).settings.DATA_KEY).toMatch(/^data-key/);
    expect((await service().get('op', 'order-1')).recoveryKitDownloadedAt).toBe('2026-12-11T11:00:00.000Z');
  });

  it('makes a kit without backup settings when backups are not on, and says so', async () => {
    await db.infrastructure.saveServerOrder(order({ backups: { state: 'refused', said: 'OVHcloud refused', at: '2026-12-11T10:00:00.000Z' }, backupSecrets: undefined }));
    await service().makeRecoveryKit('order-1', ssh);
    expect((JSON.parse((await service().recoveryKit('op', 'order-1')).text) as RecoveryKit).backup).toBeUndefined();
    expect((await service().get('op', 'order-1')).log?.join('\n')).toMatch(/holds no backup settings/);
  });

  it('makes no kit when root lacks a setting it should hold, and says which, so the install goes on', async () => {
    env = 'DATA_KEY=data-key-0123456789abcdef0123456789abcdef\n';
    await service().makeRecoveryKit('order-1', ssh);
    expect(await service().get('op', 'order-1')).toMatchObject({ recoveryKit: 'refused', recoveryKitSaid: matching(/PAYLOAD_KEY, ROOT_IDENTITY_KEY, ROOT_APP_SIGNING_KEY/) });
    await expect(service().recoveryKit('op', 'order-1')).rejects.toMatchObject({ status: 404 });
  });

  it('makes the kit once, and tells another person there is no such order', async () => {
    await service().makeRecoveryKit('order-1', ssh);
    env = ENV.replace('data-key', 'changed');
    await service().makeRecoveryKit('order-1', ssh);
    expect(commands).toHaveLength(1);
    await expect(service().recoveryKit('someone-else', 'order-1')).rejects.toThrow(ServerOrderProblem);
  });

  it('says there is no kit yet before one was made', async () => {
    await expect(service().recoveryKit('op', 'order-1')).rejects.toMatchObject({ status: 404 });
    expect((await service().get('op', 'order-1')).recoveryKit).toBe('none');
  });
});
