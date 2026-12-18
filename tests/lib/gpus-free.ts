import assert from 'node:assert/strict';
import type { AxiosInstance } from 'axios';
import { gpuAskOf } from '../../apps/backend/src/infrastructure/lib/cluster-gpus.js';

interface Deployment { name: string; appType?: string; clusterId: string; status: string }

const asksForAGpu = (entry: Deployment): boolean => {
  const ask = gpuAskOf(entry.appType ?? '', entry as unknown as Record<string, unknown>);
  return ask !== undefined && 'count' in ask;
};

export const holdingAGpu = (apps: readonly Deployment[], clusterId: string): string[] =>
  apps.filter((entry) => entry.clusterId === clusterId && asksForAGpu(entry)).map((entry) => `${entry.name} (${entry.status})`);

export async function noAppHoldsAGpu(api: AxiosInstance, clusterId: string): Promise<void> {
  const holding = holdingAGpu((await api.get('/api/deployments')).data as Deployment[], clusterId);
  assert.deepEqual(holding, [], `apps on ${clusterId} ask for its GPUs before this suite began, left by an earlier run: the stack is not as a reset leaves it`);
}
