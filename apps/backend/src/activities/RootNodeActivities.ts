import { readFile } from 'node:fs/promises';
import { ApplicationFailure } from '@temporalio/common';
import { claimSettingsFrom, createDatabase, nodeProcesses, succeeded, unpromptedGit, type Database } from '../platform/index.js';
import { hostDependencies, hostSettings } from './host-settings.js';
import { checkBucketKeys } from '../files/index.js';
import {
  BackupTargets, CredentialService, generateSshKeypair, KOALA_REPOSITORY, readOverSsh, runScriptOverSsh, ServerOrderProblem, ServerOrderService, sshAnswers, type BootstrapSsh,
} from '../infrastructure/index.js';

export type OrdersAt = <T>(work: (orders: ServerOrderService) => Promise<T>) => Promise<T>;

async function withOrders<T>(work: (orders: ServerOrderService) => Promise<T>): Promise<T> {
  const settings = hostSettings();
  const { keys } = settings;
  const db: Database = createDatabase({ mongo: settings.mongo, dataKey: keys.data });
  await db.init();
  try {
    const reporter = hostDependencies();
    const credentials = new CredentialService(db, keys.data, { claims: claimSettingsFrom(settings.role), credentials: settings.operator });
    credentials.reportTo(reporter);
    const orders = new ServerOrderService({
      store: db.infrastructure,
      dataKey: keys.data,
      credentials,
      reporter,
      backupTargets: new BackupTargets({ credentials, checkBucketKeys, reporter }),
      lsRemote: () => succeeded(nodeProcesses, { command: 'git', args: ['ls-remote', '--tags', KOALA_REPOSITORY], env: unpromptedGit({}) }),
    });
    return await work(orders);
  } finally {
    await db.close();
  }
}

const final = (error: unknown): never => {
  if (error instanceof ServerOrderProblem) throw ApplicationFailure.nonRetryable(error.message, 'ServerOrderProblem');
  throw error;
};

export async function ServerOrderFollowActivity(orderId: string): Promise<{ delivered: boolean }> {
  return withOrders((orders) => orders.follow(orderId)).catch(final);
}

export async function ServerOrderRebuildActivity(orderId: string): Promise<{ ip: string }> {
  return withOrders(async (orders) => {
    const order = await orders.order(orderId);
    if (order.ip && order.sshPrivateKey) return { ip: order.ip };
    const keypair = await generateSshKeypair(`koala-root-${orderId.slice(0, 8)}`);
    await orders.mark(orderId, 'installing-key');
    return orders.rebuild(orderId, keypair);
  }).catch(final);
}

export async function ServerOrderSshActivity(orderId: string, ordersAt: OrdersAt = withOrders, answers: (target: Parameters<typeof sshAnswers>[0]) => Promise<boolean> = sshAnswers): Promise<boolean> {
  return ordersAt(async (orders) => {
    const order = await orders.order(orderId);
    if (!order.ip) throw new Error('the server has no address yet');
    return answers(orders.targetOf(order));
  }).catch(final);
}

export async function ServerOrderDnsActivity(orderId: string): Promise<boolean> {
  return withOrders(async (orders) => (await orders.pointDomains(orderId)).done).catch(final);
}

export async function ServerOrderReleaseActivity(orderId: string): Promise<string | undefined> {
  return withOrders((orders) => orders.releaseToInstall(orderId)).catch(final);
}

const INSTALLER = new URL('../../../../scripts/root-node/install-root.sh', import.meta.url);

export async function ServerOrderBootstrapActivity(orderId: string, release: string, ordersAt: OrdersAt = withOrders): Promise<void> {
  const installer = await readFile(INSTALLER, 'utf8');
  return ordersAt((orders) => orders.bootstrap(orderId, release, { installer, run: runScriptOverSsh, read: readOverSsh })).catch(final);
}

const overSsh = async (): Promise<BootstrapSsh> => ({ installer: await readFile(INSTALLER, 'utf8'), run: runScriptOverSsh, read: readOverSsh });

export async function ServerOrderTakeOverActivity(orderId: string, ordersAt: OrdersAt = withOrders): Promise<boolean> {
  const ssh = await overSsh();
  return ordersAt(async (orders) => (await orders.checkTakeOver(orderId, ssh)).done).catch(final);
}

export async function ServerOrderBackupsActivity(orderId: string, ordersAt: OrdersAt = withOrders): Promise<boolean> {
  const ssh = await overSsh();
  return ordersAt(async (orders) => (await orders.provisionBackups(orderId, ssh)).done).catch(final);
}

export async function ServerOrderRecoveryKitActivity(orderId: string, ordersAt: OrdersAt = withOrders): Promise<void> {
  const ssh = await overSsh();
  return ordersAt((orders) => orders.makeRecoveryKit(orderId, ssh)).catch(final);
}

export async function ServerOrderReverseDnsActivity(orderId: string): Promise<boolean> {
  return withOrders(async (orders) => (await orders.setReverseDns(orderId)).done).catch(final);
}

export async function ServerOrderMailCheckActivity(orderId: string, ordersAt: OrdersAt = withOrders, run: BootstrapSsh['run'] = runScriptOverSsh): Promise<void> {
  return ordersAt(async (orders) => {
    const order = await orders.order(orderId);
    if (!order.ip) throw new Error('the server has no address yet');
    const lines: string[] = [];
    const quoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const script = `[ -f /opt/nowrinkles/scripts/root-node/mail-check.ts ] || exit 3\ncd /opt/nowrinkles && npx tsx scripts/root-node/mail-check.ts ${quoted(order.domain)} --ip ${quoted(order.ip)} --json`;
    const code = await run(orders.targetOf(order), script, (line) => lines.push(line));
    await orders.recordMailCheck(orderId, code === 3 ? undefined : lines.join('\n'));
  }).catch(final);
}

export async function ServerOrderStoppedActivity(orderId: string): Promise<void> {
  return withOrders((orders) => orders.stopped(orderId));
}

export async function ServerOrderFailedActivity(orderId: string, reason: string): Promise<void> {
  return withOrders((orders) => orders.failed(orderId, reason));
}
