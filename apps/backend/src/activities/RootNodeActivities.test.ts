import { readFile } from 'node:fs/promises';
import { ApplicationFailure } from '@temporalio/common';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { readOverSsh, runScriptOverSsh, ServerOrderProblem, type BootstrapSsh, type ServerOrderService } from '../infrastructure/index.js';
import { ServerOrderBackupsActivity, ServerOrderBootstrapActivity, ServerOrderRecoveryKitActivity, ServerOrderTakeOverActivity } from './RootNodeActivities.js';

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
