import { resolve } from 'node:path';
import { ApplicationFailure } from '@temporalio/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Reach } from '../infrastructure/index.js';
import { bundled, temporalTestEnvironment, type TestTemporal } from './testing/temporal-test-env.js';
import { testWorker } from './testing/test-worker.js';

const DESK = { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1\nkind: Config\n' } as Reach;

let env: TestTemporal;
beforeAll(async () => { env = await temporalTestEnvironment(); });
afterAll(async () => { await env.teardown(); });

describe('syncing Open WebUI\'s settings, its search settings pushed as a step of their own', () => {
  it('asks only the push again when it fails for now, never applying or restarting Open WebUI again', async () => {
    const taskQueue = `sync-openwebui-${Math.random().toString(36).slice(2, 8)}`;
    const ran: string[] = [];
    let pushes = 0;
    const worker = await testWorker(env, {
      namespace: env.namespace ?? 'default',
      taskQueue,
      workflowBundle: await bundled(resolve(import.meta.dirname, 'testing/model-ready.fixture-workflow.ts')),
      activities: {
        SyncConfigActivity: async () => { ran.push('sync'); return { status: 'synced', msg: 'synced', namespace: 'chat-1' }; },
        PushOpenWebUiSettingsActivity: async (args: { namespace: string; webuiEnableWebSearch?: boolean }) => {
          ran.push(`push ${args.namespace} ${String(args.webuiEnableWebSearch)}`);
          pushes += 1;
          if (pushes === 1) throw ApplicationFailure.retryable('Open WebUI refused the connection (ECONNREFUSED)');
        },
        CheckWorkloadActivity: async () => { ran.push('check'); return { health: 'healthy', reason: '' }; },
      },
    });
    const result: unknown = await worker.runUntil(env.client.workflow.execute('executeSyncConfigWorkflow', {
      taskQueue, workflowId: `syncs-${taskQueue}`,
      args: [{ name: 'chat', namespace: 'chat-1', clusterId: DESK.clusterId, reach: DESK, clusterName: 'desk', strategy: 'native', appType: 'openwebui', deploymentId: 'd2', logFile: '/dev/null', webuiEnableWebSearch: true }],
    }));
    expect(result).toMatchObject({ status: 'synced', workload: 'healthy' });
    expect(ran).toEqual(['sync', 'push chat-1 true', 'push chat-1 true', 'check']);
  });
});
