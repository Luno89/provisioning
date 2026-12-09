import { randomBytes } from 'node:crypto';
import { Connection } from '@temporalio/client';
import { describe, expect, inject, it } from 'vitest';
import { createClient } from '@koala/engine-core/temporal';
import type { ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import { testPayloadBlobs } from '../../platform/lib/test-database.js';
import { environmentForFile } from '../../workflows/testing/test-worker.js';
import { realTemporalEnvironment } from '../../workflows/testing/temporal-test-env.js';
import { askOf, buildArgsOf } from '../lib/app-jobs.js';
import { appJobArgs } from './app-job-args.js';
import { executeDeployAppWorkflow } from '../../workflows/AppDeployWorkflow.js';
import { executePipelineRunWorkflow } from '../../workflows/PipelineRunWorkflow.js';

const file = environmentForFile(realTemporalEnvironment);
const CLUSTER: ClusterMetadata = { id: 'c1', name: 'desk', provider: 'machine', machineId: 'desk', status: 'healthy' };
const secrets = (count: number): string => Array.from({ length: count }, (_, at) => `SECRET_${at}=${randomBytes(48).toString('hex')}`).join('\n');

const LARGEST: DeploymentMetadata = {
  id: 'big1', name: 'big', clusterId: 'c1', strategy: 'native', status: 'running', ownerId: 'ann', deploymentId: 'big1-stack', namespace: 'big-1a2b3c',
  appType: 'gitapp', gitappProjectId: 'p1', gitappImageTag: 'registry.local:5000/acme/big:abc123', gitappEnv: secrets(3000),
  modules: Array.from({ length: 400 }, (_, at) => `module_${at}`),
};

describe('the largest ask, started through the production converter and its store', () => {
  it('starts an app job and a build whose sealed arguments are kept outside Temporal, Temporal holding only a claim to them', async () => {
    const connection = await Connection.connect({ address: inject('temporalAddress') });
    const namespace = file.env.namespace ?? 'default';
    const { blobs, stored } = testPayloadBlobs();
    const client = createClient({ connection, namespace, payloads: { ring: 'a-payload-key-for-the-largest-ask', blobs } });
    const queue = `largest-${Math.random().toString(36).slice(2, 8)}`;
    const ask = askOf(LARGEST, 'app-deploy', { at: '2026-12-09T10:00:00.000Z', logPath: '/logs/big.log' });
    const appArgs = appJobArgs(LARGEST, ask, { handed: { clusterId: 'c1', machine: { deviceId: 'desk' } }, cluster: CLUSTER, all: [LARGEST] });
    const project = { id: 'p1', giteaOwner: 'acme', giteaRepo: 'big' };
    const run = { id: 'p1-sha', commitSha: 'a'.repeat(40), ref: `refs/heads/${'b'.repeat(200)}`, logFile: `/logs/${'c'.repeat(200)}.log` };
    const started = [
      await client.workflow.start(executeDeployAppWorkflow, { workflowId: `app-big1-1-${queue}`, taskQueue: queue, args: [appArgs as never] }),
      await client.workflow.start(executePipelineRunWorkflow, { workflowId: `pipeline-run-p1-${queue}`, taskQueue: queue, args: [buildArgsOf(project, run)] }),
    ];
    const blobsOf = new Set((await stored()).map((blob) => blob.workflowId));
    expect(blobsOf.has(`app-big1-1-${queue}`), 'the app job\'s arguments are stored outside Temporal').toBe(true);
    for (const handle of started) {
      const history = await handle.fetchHistory();
      const input = history.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads?.[0];
      expect(input, `${handle.workflowId} has its input`).toBeDefined();
      expect(input?.data?.byteLength ?? 0, `${handle.workflowId}'s input in Temporal`).toBeLessThan(128 * 1024);
      await handle.terminate('the test only started it');
    }
    await connection.close();
  });
});
