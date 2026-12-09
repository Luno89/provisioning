import { defaultPayloadConverter, type Payload } from '@temporalio/common';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AppJobAction, ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import { buildDataConverter } from '../../platform/lib/temporal-codec.js';
import { OFFLOAD_ABOVE_BYTES, type PayloadBlobs } from '../../platform/lib/payload-storage.js';
import { askOf } from '../lib/app-jobs.js';
import { appJobArgs } from './app-job-args.js';

const KEY = 'test-master-key-for-the-largest-ask';
const TEMPORAL_PAYLOAD_LIMIT = 2 * 1024 * 1024;
const CLUSTER: ClusterMetadata = { id: 'c1', name: 'desk', provider: 'machine', machineId: 'desk', status: 'healthy' };

const lines = (count: number, width: number): string => Array.from({ length: count }, (_, at) => `KEY_${at}=${'v'.repeat(width)}`).join('\n');

const LARGEST: DeploymentMetadata = {
  id: 'big1', name: 'big', clusterId: 'c1', strategy: 'native', status: 'running', ownerId: 'ann', deploymentId: 'big1-stack', namespace: 'big-1a2b3c',
  appType: 'vllm', vllmModel: 'org/a-model-with-a-long-name', vllmHfToken: `hf_${'x'.repeat(64)}`, vllmGpuCount: 2,
  gitappProjectId: 'p1', gitappImageTag: 'registry.local:5000/acme/big:abc123', gitappEnv: lines(4096, 240),
  modules: Array.from({ length: 400 }, (_, at) => `module_${at}`),
  storage: Object.fromEntries(Array.from({ length: 50 }, (_, at) => [`volume${at}`, '100Gi'])),
  appSettings: Object.fromEntries(Array.from({ length: 200 }, (_, at) => [`setting_${at}`, 's'.repeat(200)])),
};

async function sealed(args: unknown, blobs?: PayloadBlobs): Promise<{ payload: Payload; offloadAbove: number | undefined }> {
  const converter = buildDataConverter(KEY, blobs);
  let payloads: Payload[] = [defaultPayloadConverter.toPayload(args)];
  for (const codec of converter.payloadCodecs) payloads = await codec.encode(payloads);
  return { payload: payloads[0]!, offloadAbove: converter.externalStorage?.payloadSizeThreshold };
}

describe('an ask\'s arguments, as the payload converter seals them', () => {
  it('pass the converter for every job at the largest an app can be, and fit in Temporal or are kept outside it', async () => {
    const place = { handed: { clusterId: 'c1', machine: { deviceId: 'desk' } }, cluster: CLUSTER, all: [LARGEST] };
    for (const action of ['app-deploy', 'app-resize', 'app-sync-config', 'app-destroy'] as AppJobAction[]) {
      const ask = askOf(LARGEST, action, { at: '2026-12-09T10:00:00.000Z', logPath: '/logs/big.log', newStorage: action === 'app-resize' ? { data: '200Gi' } : undefined });
      const args = appJobArgs(LARGEST, ask, place);
      const { payload, offloadAbove } = await sealed(args, mock<PayloadBlobs>());
      const size = payload.data?.byteLength ?? 0;
      expect(size, `${action}'s sealed arguments`).toBeGreaterThan(0);
      if (size > (offloadAbove ?? Number.POSITIVE_INFINITY)) expect(offloadAbove, `${action}'s arguments are kept outside Temporal`).toBe(OFFLOAD_ABOVE_BYTES);
      else expect(size, `${action}'s arguments fit in a Temporal payload`).toBeLessThan(TEMPORAL_PAYLOAD_LIMIT);
    }
  });

  it('are refused by the converter if they cannot be sealed, so such an ask fails here and not in front of a person', async () => {
    await expect(sealed({ big: BigInt(1) })).rejects.toThrow();
  });
});
