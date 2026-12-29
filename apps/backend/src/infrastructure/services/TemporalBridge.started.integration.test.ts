import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import { realTemporalEnvironment } from '../../workflows/testing/temporal-test-env.js';
import { environmentForFile } from '../../workflows/testing/test-worker.js';
import { testClient } from '@koala/engine-core/testing/temporal';
import { startedFor } from '../../platform/index.js';
import { TemporalBridge } from './TemporalBridge.js';

const file = environmentForFile(realTemporalEnvironment);

describe('what a workflow was started with, on a real Temporal', () => {
  it('is read back whole while it runs and after it ended, and is missing for a workflow Temporal never had', async () => {
    const client = testClient(file.env);
    const bridge = new TemporalBridge(memoryDatabase(), testDataDir());
    bridge.client = client;
    const given = { ticket: { runId: 'run-kept' }, procedure: { id: 'write', version: '3', nodes: [{ id: 'say', kind: 'text', settings: { text: 'kept as it was' } }] } };
    const workflowId = `kept-${file.env.namespace ?? 'default'}-${Date.now().toString(36)}`;
    const handle = await client.workflow.start('AgentRunWorkflow', { ...startedFor('ann'), workflowId, taskQueue: `${workflowId}-nobody`, args: [given] });
    expect(await bridge.startedWith(workflowId)).toEqual([given]);
    await handle.terminate('the test is over');
    expect(await bridge.startedWith(workflowId)).toEqual([given]);
    expect(await bridge.startedWith(`${workflowId}-never`)).toBeUndefined();
  });
});
