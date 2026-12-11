import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activityFailed, blocks, cancelled, ran, resetTemporal, signal, temporal } from './testing/workflow-api.js';

vi.mock('@temporalio/workflow', async () => (await import('./testing/workflow-api.js')).workflowApi);

const { RootNodeWorkflow, backupsAgainSignal } = await import('./RootNodeWorkflow.js');

const answeredInTurn = <T>(...answers: T[]) => () => (answers.length > 1 ? answers.shift() : answers[0]);

beforeEach(() => {
  resetTemporal();
  temporal.answers = {
    ServerOrderFollowActivity: answeredInTurn({ delivered: false }, { delivered: true }),
    ServerOrderRebuildActivity: () => undefined,
    ServerOrderSshActivity: answeredInTurn(false, true),
    ServerOrderDnsActivity: answeredInTurn(false, true),
    ServerOrderReleaseActivity: answeredInTurn(undefined, 'v2026.12.1'),
    ServerOrderBootstrapActivity: () => undefined,
    ServerOrderBackupsActivity: () => true,
    ServerOrderRecoveryKitActivity: () => undefined,
    ServerOrderReverseDnsActivity: answeredInTurn(false, true),
    ServerOrderMailCheckActivity: () => undefined,
    ServerOrderStoppedActivity: () => undefined,
    ServerOrderFailedActivity: () => undefined,
  };
});

describe('a root server ordered for a person', () => {
  it('follows the order until the server is delivered, waits for it to answer, its names and a release, then sets root up on it', async () => {
    await RootNodeWorkflow('order-1');
    expect(ran()).toEqual([
      'ServerOrderFollowActivity', 'ServerOrderFollowActivity', 'ServerOrderRebuildActivity',
      'ServerOrderSshActivity', 'ServerOrderSshActivity', 'ServerOrderDnsActivity', 'ServerOrderDnsActivity',
      'ServerOrderReleaseActivity', 'ServerOrderReleaseActivity', 'ServerOrderBootstrapActivity',
      'ServerOrderBackupsActivity', 'ServerOrderRecoveryKitActivity',
      'ServerOrderReverseDnsActivity', 'ServerOrderReverseDnsActivity', 'ServerOrderMailCheckActivity',
    ]);
    expect(temporal.slept).toEqual(['1 minute', '20 seconds', '5 minutes', '1 hour', '5 minutes']);
    expect(temporal.called.find((call) => call.activity === 'ServerOrderBootstrapActivity')?.args).toEqual(['order-1', 'v2026.12.1']);
  });

  it('tries its backups again only when the person asks, and then makes the recovery kit', async () => {
    temporal.answers.ServerOrderBackupsActivity = answeredInTurn(false, true);
    const waiting = blocks();
    const ordered = RootNodeWorkflow('order-1');
    await waiting;
    expect(ran().filter((step) => step === 'ServerOrderBackupsActivity')).toHaveLength(1);
    expect(ran()).not.toContain('ServerOrderRecoveryKitActivity');
    await signal(backupsAgainSignal as unknown as string);
    await ordered;
    expect(ran().filter((step) => step === 'ServerOrderBackupsActivity')).toHaveLength(2);
    expect(ran()).toContain('ServerOrderRecoveryKitActivity');
  });

  it('sets up neither backups nor mail on an order a release before them started', async () => {
    temporal.unpatched = new Set(['root-backups', 'root-mail-reputation']);
    await RootNodeWorkflow('order-1');
    expect(ran().at(-1)).toBe('ServerOrderBootstrapActivity');
  });

  it('records the order stopped when it is cancelled, and failed with the reason a step gave', async () => {
    temporal.answers.ServerOrderRebuildActivity = () => { throw cancelled(); };
    await RootNodeWorkflow('order-1');
    expect(ran().at(-1)).toBe('ServerOrderStoppedActivity');
    temporal.answers.ServerOrderFollowActivity = () => ({ delivered: true });
    temporal.answers.ServerOrderRebuildActivity = () => { throw activityFailed('OVHcloud refused the reinstall: server is in rescue mode'); };
    await RootNodeWorkflow('order-2');
    expect(temporal.called.at(-1)).toMatchObject({ activity: 'ServerOrderFailedActivity', args: ['order-2', 'OVHcloud refused the reinstall: server is in rescue mode'] });
  });
});
