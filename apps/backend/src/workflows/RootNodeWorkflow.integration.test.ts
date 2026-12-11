import { describe, expect, it } from 'vitest';
import { ApplicationFailure } from '@temporalio/common';
import { clockSkippingEnvironment } from './testing/temporal-test-env.js';
import { environmentForFile, uniqueName, testWorker } from './testing/test-worker.js';
import { serverOrderWorkflowsOn } from '../infrastructure/services/server-order-workflows.js';
import type { ServerOrder } from '../infrastructure/lib/server-orders.js';

const temporal = environmentForFile(clockSkippingEnvironment);

interface Script {
  undelivered?: number;
  sshTries?: number;
  dnsTries?: number;
  releaseTries?: number;
  bootstrapFails?: string;
  reverseTries?: number;
  rebuildDown?: number;
  backupTries?: number;
  takeOverRefusals?: number;
}

function activities(script: Script, done: string[], askAgain: () => Promise<void> = async () => undefined, ranIt: () => Promise<void> = async () => undefined) {
  let follows = 0;
  let sshes = 0;
  let dns = 0;
  let releases = 0;
  let reverses = 0;
  let rebuilds = 0;
  let backups = 0;
  let checks = 0;
  return {
    ServerOrderTakeOverActivity: async () => {
      checks += 1;
      done.push('check server');
      if (checks > (script.takeOverRefusals ?? 0)) return true;
      await ranIt();
      return false;
    },
    ServerOrderFollowActivity: async () => { follows += 1; done.push('follow'); return { delivered: follows > (script.undelivered ?? 0) }; },
    ServerOrderRebuildActivity: async () => {
      rebuilds += 1;
      done.push('rebuild');
      if (rebuilds <= (script.rebuildDown ?? 0)) throw Object.assign(new Error('connect ECONNREFUSED 51.68.0.1:443'), { code: 'ECONNREFUSED' });
      return { ip: '203.0.113.7' };
    },
    ServerOrderSshActivity: async () => { sshes += 1; done.push('ssh'); return sshes > (script.sshTries ?? 0); },
    ServerOrderDnsActivity: async () => { dns += 1; done.push('dns'); return dns > (script.dnsTries ?? 0); },
    ServerOrderReleaseActivity: async () => { releases += 1; done.push('release'); return releases > (script.releaseTries ?? 0) ? 'v2026.10.29' : undefined; },
    ServerOrderBootstrapActivity: async (_orderId: string, release: string) => {
      done.push(`bootstrap ${release}`);
      if (script.bootstrapFails) throw ApplicationFailure.nonRetryable(script.bootstrapFails, 'BootstrapFailed');
    },
    ServerOrderBackupsActivity: async () => {
      backups += 1;
      done.push('backups');
      if (backups > (script.backupTries ?? 0)) return true;
      await askAgain();
      return false;
    },
    ServerOrderRecoveryKitActivity: async () => { done.push('recovery kit'); },
    ServerOrderReverseDnsActivity: async () => { reverses += 1; done.push('reverse dns'); return reverses > (script.reverseTries ?? 0); },
    ServerOrderMailCheckActivity: async () => { done.push('mail check'); },
    ServerOrderStoppedActivity: async () => { done.push('stopped'); },
    ServerOrderFailedActivity: async (_orderId: string, reason: string) => { done.push(`failed: ${reason}`); },
  };
}

async function run(script: Script, start: 'buy' | 'take-over' = 'buy'): Promise<string[]> {
  const done: string[] = [];
  const taskQueue = uniqueName('root-node');
  const orders = serverOrderWorkflowsOn({ client: async () => temporal.env.client, queue: taskQueue });
  const order: Pick<ServerOrder, 'id' | 'ownerId' | 'takeOver'> = { id: taskQueue, ownerId: 'op', ...(start === 'take-over' ? { takeOver: { address: '51.68.10.20' } } : {}) };
  let workflowId = '';
  const ranIt = async (): Promise<void> => { done.push('signal keyInstalled'); await orders.signalOrder(workflowId, 'keyInstalled'); };
  const worker = await testWorker(temporal.env, { taskQueue, workflows: 'RootNodeWorkflow.ts', activities: activities(script, done, () => orders.signalOrder(workflowId, 'backupsAgain'), ranIt) });
  await worker.runUntil(async () => {
    workflowId = await orders.startFollowing(order);
    if (start === 'take-over') await ranIt();
    await temporal.env.client.workflow.getHandle(workflowId).result();
  });
  return done;
}

describe('following a bought server until root runs on it', () => {
  it('waits for delivery, SSH, the domains and a signed release however long each takes, installs root, sets up its backups again each time the person asks while they wait on them, keeps its recovery kit, then sets its reverse DNS once OVHcloud sees its name and checks its mail', async () => {
    const done = await run({ undelivered: 3, sshTries: 2, dnsTries: 1, releaseTries: 2, backupTries: 2, reverseTries: 2 });
    expect(done).toEqual([
      'follow', 'follow', 'follow', 'follow',
      'rebuild',
      'ssh', 'ssh', 'ssh',
      'dns', 'dns',
      'release', 'release', 'release',
      'bootstrap v2026.10.29',
      'backups', 'backups', 'backups',
      'recovery kit',
      'reverse dns', 'reverse dns', 'reverse dns',
      'mail check',
    ]);
  });

  it('takes over a named server only once the person says they ran the command, checks it again each time they say so after a refusal, then installs root as on a bought one', async () => {
    const done = await run({ takeOverRefusals: 2 }, 'take-over');
    expect(done).toEqual([
      'signal keyInstalled',
      'check server', 'signal keyInstalled',
      'check server', 'signal keyInstalled',
      'check server',
      'dns',
      'release',
      'bootstrap v2026.10.29',
      'backups',
      'recovery kit',
      'reverse dns',
      'mail check',
    ]);
  });

  it('keeps at a step while what it needs is down, however many tries that takes', async () => {
    const done = await run({ rebuildDown: 7 });
    expect(done.filter((step) => step === 'rebuild')).toHaveLength(8);
    expect(done.at(-1)).toBe('mail check');
  });

  it('records why when installing root fails, and goes no further', async () => {
    const done = await run({ bootstrapFails: 'Installing root ended with 1' });
    expect(done.at(-1)).toBe('failed: Installing root ended with 1');
  });

  it('records that it stopped following when cancelled, and says the server is still bought', async () => {
    const done: string[] = [];
    const taskQueue = uniqueName('root-node');
    const orders = serverOrderWorkflowsOn({ client: async () => temporal.env.client, queue: taskQueue });
    const worker = await testWorker(temporal.env, { taskQueue, workflows: 'RootNodeWorkflow.ts', activities: activities({ undelivered: 1_000_000 }, done) });
    await worker.runUntil(async () => {
      const workflowId = await orders.startFollowing({ id: taskQueue, ownerId: 'op' });
      const handle = temporal.env.client.workflow.getHandle(workflowId);
      const follows = async (count: number) => { while (done.filter((step) => step === 'follow').length < count) await new Promise((wait) => setTimeout(wait, 50)); };
      await follows(1);
      await temporal.env.sleep('1 minute');
      await follows(2);
      await orders.stopFollowing(workflowId);
      await handle.result();
    });
    expect(done.at(-1)).toBe('stopped');
    expect(done).not.toContain('rebuild');
  });
});
