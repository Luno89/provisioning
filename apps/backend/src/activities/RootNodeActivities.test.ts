import { readFile } from 'node:fs/promises';
import { ApplicationFailure } from '@temporalio/common';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { readOverSsh, runScriptOverSsh, ServerOrderProblem, type BootstrapSsh, type ServerOrderService } from '../infrastructure/index.js';
import { deliveredOrder } from '../infrastructure/testing/server-order-fixture.js';
import { hostWorkerSettingsFrom, type Database } from '../platform/index.js';
import { testAppSigningKey, testIdentityKey, testKeyEnv } from '../platform/testing/keys.js';
import { testDataDir } from '../platform/testing/data-dir.js';
import { dependencyStatesFor } from '../platform/wiring/dependencies.js';
import { giveHostActivities, hostClusterAccess } from './host-settings.js';
import { ServerOrderBackupsActivity, ServerOrderBootstrapActivity, ServerOrderFailedActivity, ServerOrderMailCheckActivity, ServerOrderRecoveryKitActivity, ServerOrderSshActivity, ServerOrderStoppedActivity, ServerOrderTakeOverActivity } from './RootNodeActivities.js';

const opened = vi.hoisted(() => ({ databases: [] as Array<{ mongo: unknown; closed: boolean }>, roots: undefined as Database | undefined }));

vi.mock('../platform/index.js', async (actual) => {
  const { memoryDatabase: inMemory } = await import('../platform/testing/memory-database.js');
  opened.roots = inMemory();
  return {
    ...(await actual<typeof import('../platform/index.js')>()),
    createDatabase: ({ mongo }: { mongo: unknown }) => {
      const record = { mongo, closed: false };
      opened.databases.push(record);
      return { ...opened.roots!, close: async () => { record.closed = true; } };
    },
  };
});

const ordersGiving = (orders: ServerOrderService) => <T>(work: (given: ServerOrderService) => Promise<T>): Promise<T> => work(orders);

describe('installing root on an ordered server', () => {
  it('hands the order\'s bootstrap the root installer from the repository and runs it over SSH', async () => {
    const orders = mock<ServerOrderService>();
    const handed: BootstrapSsh[] = [];
    orders.bootstrap.mockImplementation(async (_id, _release, ssh) => { handed.push(ssh); });
    await ServerOrderBootstrapActivity('order-1', 'v1.2.3', ordersGiving(orders));
    const installer = await readFile(new URL('../../../../scripts/root-node/install-root.sh', import.meta.url), 'utf8');
    expect(orders.bootstrap).toHaveBeenCalledWith('order-1', 'v1.2.3', expect.anything());
    expect(handed).toEqual([{ installer, run: runScriptOverSsh, read: readOverSsh }]);
  });

  it('fails for good when the order cannot be bootstrapped, and leaves any other failure to be tried again', async () => {
    const refused = mock<ServerOrderService>();
    refused.bootstrap.mockRejectedValue(new ServerOrderProblem(409, 'the order has no domain'));
    const failure = await ServerOrderBootstrapActivity('order-1', 'v1.2.3', ordersGiving(refused)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApplicationFailure);
    expect(failure).toMatchObject({ message: 'the order has no domain', type: 'ServerOrderProblem', nonRetryable: true });

    const lost = mock<ServerOrderService>();
    const cut = new Error('the SSH connection was cut off');
    lost.bootstrap.mockRejectedValue(cut);
    await expect(ServerOrderBootstrapActivity('order-1', 'v1.2.3', ordersGiving(lost))).rejects.toBe(cut);
  });
});

describe('backing up an ordered root and keeping its recovery kit', () => {
  it('sets up backups over SSH and says whether the step is done or waits on the person', async () => {
    const orders = mock<ServerOrderService>();
    const handed: BootstrapSsh[] = [];
    orders.provisionBackups.mockImplementation(async (_id, ssh) => { handed.push(ssh); return { done: false }; });
    expect(await ServerOrderBackupsActivity('order-1', ordersGiving(orders))).toBe(false);
    expect(handed[0]).toMatchObject({ run: runScriptOverSsh, read: readOverSsh });
  });

  it('makes the recovery kit over SSH, and a problem with the order fails it for good', async () => {
    const orders = mock<ServerOrderService>();
    orders.makeRecoveryKit.mockResolvedValue(undefined);
    await ServerOrderRecoveryKitActivity('order-1', ordersGiving(orders));
    expect(orders.makeRecoveryKit).toHaveBeenCalledWith('order-1', expect.objectContaining({ read: readOverSsh }));
    const refused = mock<ServerOrderService>();
    refused.makeRecoveryKit.mockRejectedValue(new ServerOrderProblem(404, 'No such server order'));
    await expect(ServerOrderRecoveryKitActivity('order-1', ordersGiving(refused))).rejects.toMatchObject({ nonRetryable: true });
  });
});

describe('checking a server the person is handing over', () => {
  it('checks it over SSH and says whether it is taken over or waits on the person again', async () => {
    const orders = mock<ServerOrderService>();
    const handed: BootstrapSsh[] = [];
    orders.checkTakeOver.mockImplementationOnce(async (_id, ssh) => { handed.push(ssh); return { done: false }; }).mockResolvedValue({ done: true });
    expect(await ServerOrderTakeOverActivity('order-1', ordersGiving(orders))).toBe(false);
    expect(await ServerOrderTakeOverActivity('order-1', ordersGiving(orders))).toBe(true);
    expect(handed[0]).toMatchObject({ run: runScriptOverSsh, read: readOverSsh });
    const refused = mock<ServerOrderService>();
    refused.checkTakeOver.mockRejectedValue(new ServerOrderProblem(404, 'No such server order'));
    await expect(ServerOrderTakeOverActivity('order-1', ordersGiving(refused))).rejects.toMatchObject({ nonRetryable: true });
  });
});

describe('waiting for an ordered server to answer over SSH', () => {
  const target = { host: '203.0.113.7', privateKey: 'the-key', hostKey: 'ssh-ed25519 AAAAHOST' };

  it('signs in to the server at the order\'s address with the order\'s key and host key, and says whether it answered', async () => {
    const orders = mock<ServerOrderService>();
    orders.order.mockResolvedValue(deliveredOrder('root-node-activities-key'));
    orders.targetOf.mockReturnValue(target);
    const asked: unknown[] = [];
    const answers = async (to: unknown): Promise<boolean> => { asked.push(to); return asked.length > 1; };
    expect(await ServerOrderSshActivity('order-1', ordersGiving(orders), answers)).toBe(false);
    expect(await ServerOrderSshActivity('order-1', ordersGiving(orders), answers)).toBe(true);
    expect(asked).toEqual([target, target]);
  });

  it('is tried again while the server has no address yet, and fails for good when the order is gone', async () => {
    const orders = mock<ServerOrderService>();
    orders.order.mockResolvedValue(deliveredOrder('root-node-activities-key', { ip: undefined }));
    const answers = async (): Promise<boolean> => true;
    const waiting = await ServerOrderSshActivity('order-1', ordersGiving(orders), answers).catch((error: unknown) => error);
    expect(waiting).not.toBeInstanceOf(ApplicationFailure);
    expect(waiting).toMatchObject({ message: 'the server has no address yet' });
    const gone = mock<ServerOrderService>();
    gone.order.mockRejectedValue(new ServerOrderProblem(404, 'No such server order'));
    await expect(ServerOrderSshActivity('order-1', ordersGiving(gone), answers)).rejects.toMatchObject({ nonRetryable: true });
  });
});

describe('checking an installed root\'s mail', () => {
  const ranOn = (code: number, lines: string[]) => {
    const scripts: Array<{ target: unknown; script: string }> = [];
    const run = async (target: unknown, script: string, onLine: (line: string) => void): Promise<number> => {
      scripts.push({ target, script });
      for (const line of lines) onLine(line);
      return code;
    };
    return { run, scripts };
  };

  it('runs root\'s own mail check on the server for its domain and address, and records what it said', async () => {
    const orders = mock<ServerOrderService>();
    orders.order.mockResolvedValue(deliveredOrder('root-node-activities-key', { domain: 'o\'brien.dev' }));
    orders.targetOf.mockReturnValue({ host: '203.0.113.7', privateKey: 'the-key' });
    const ssh = ranOn(0, ['{"spf":"pass",', '"dkim":"pass"}']);
    await ServerOrderMailCheckActivity('order-1', ordersGiving(orders), ssh.run);
    expect(ssh.scripts.map(({ target }) => target)).toEqual([{ host: '203.0.113.7', privateKey: 'the-key' }]);
    expect(ssh.scripts[0]?.script).toContain('mail-check.ts \'o\'\\\'\'brien.dev\' --ip \'203.0.113.7\' --json');
    expect(orders.recordMailCheck).toHaveBeenCalledWith('order-1', '{"spf":"pass",\n"dkim":"pass"}');
  });

  it('records no check for a root whose release has no mail check, and none for a server with no address yet', async () => {
    const orders = mock<ServerOrderService>();
    orders.order.mockResolvedValue(deliveredOrder('root-node-activities-key'));
    orders.targetOf.mockReturnValue({ host: '203.0.113.7', privateKey: 'the-key' });
    await ServerOrderMailCheckActivity('order-1', ordersGiving(orders), ranOn(3, []).run);
    expect(orders.recordMailCheck).toHaveBeenCalledWith('order-1', undefined);
    const unaddressed = mock<ServerOrderService>();
    unaddressed.order.mockResolvedValue(deliveredOrder('root-node-activities-key', { ip: undefined }));
    await expect(ServerOrderMailCheckActivity('order-1', ordersGiving(unaddressed), ranOn(0, []).run)).rejects.toThrow('the server has no address yet');
    expect(unaddressed.recordMailCheck).not.toHaveBeenCalled();
  });
});

describe('ending an ordered server\'s follow, on the Mongo the host worker was given', () => {
  it('opens the host worker\'s own database for each step, marks the order stopped or failed there, and closes it again', async () => {
    const settings = hostWorkerSettingsFrom({
      NODE_ENV: 'development', ...testKeyEnv('root-node-unit'), ROLE: 'root', ROOT_IDENTITY_KEY: testIdentityKey(), ROOT_APP_SIGNING_KEY: testAppSigningKey(),
      MONGO_URI: 'mongodb://127.0.0.1:1/root', TEMPORAL_CONNECTION_ADDRESS: '127.0.0.1:1', TEMPORAL_NAMESPACE: 'default', TEMPORAL_TLS_CA: `${testDataDir()}/no-ca.pem`,
      DATA_DIR: testDataDir(), HEALTH_PORT: '0', TEMPORAL_METRICS_PORT: '0', PUBLIC_URL: 'https://app.root.test', INSTANCE_IMAGE_TAG: 'v1',
    });
    giveHostActivities(settings, hostClusterAccess(settings), dependencyStatesFor(settings));
    const roots = opened.roots!;
    await roots.infrastructure.saveServerOrder(deliveredOrder('root-node-unit', { id: 'order-stopped', orderId: 4521 }));
    await roots.infrastructure.saveServerOrder(deliveredOrder('root-node-unit', { id: 'order-failed' }));

    await ServerOrderStoppedActivity('order-stopped');
    await ServerOrderFailedActivity('order-failed', 'the installer exited with 3');

    expect(await roots.infrastructure.getServerOrder('order-stopped')).toMatchObject({ state: 'stopped', detail: expect.stringContaining('OVHcloud order 4521') as unknown });
    expect(await roots.infrastructure.getServerOrder('order-failed')).toMatchObject({ state: 'failed', detail: 'the installer exited with 3' });
    expect(opened.databases).toEqual([{ mongo: settings.mongo, closed: true }, { mongo: settings.mongo, closed: true }]);
  });
});
