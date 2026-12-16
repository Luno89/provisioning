import { describe, expect, it, vi } from 'vitest';
import type { ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { appModelRemover } from './machines.js';

const depOn = (clusterId: string): DeploymentMetadata => ({
  id: 'dep-1',
  name: 'chat-llm',
  clusterId,
  strategy: 'native',
  appType: 'vllm',
  ownerId: 'bo',
  status: 'destroying',
  vllmModel: 'Qwen/Qwen3-8B',
});

async function removerWith(cluster: ClusterMetadata, opts: { isKoalasCluster?: (id: string) => boolean; koalaMachineId?: string } = {}) {
  const db = memoryDatabase();
  await db.infrastructure.saveCluster(cluster);
  const removeModelOfDestroyedApp = vi.fn(async () => ({ removed: true as const }));
  const remove = appModelRemover({
    db,
    clusters: { isKoalasCluster: opts.isKoalasCluster ?? (() => false) },
    koalaMachineId: opts.koalaMachineId,
    machines: { removeModelOfDestroyedApp },
  });
  return { remove, removeModelOfDestroyedApp };
}

describe('removing a destroyed app\'s downloaded model on its machine', () => {
  it('routes removal to the machine recorded on the deployment\'s cluster', async () => {
    const { remove, removeModelOfDestroyedApp } = await removerWith(
      { id: 'machine-desk', name: 'desk', machineId: 'desk', status: 'healthy', ownerId: 'bo', createdAt: 'then' },
      { koalaMachineId: 'koala-host' },
    );
    const dep = depOn('machine-desk');
    expect(await remove(dep)).toEqual({ removed: true });
    expect(removeModelOfDestroyedApp).toHaveBeenCalledWith(dep, 'desk');
  });

  it('uses Koala\'s own machine when the deployment ran on Koala\'s cluster without a machineId on the cluster record', async () => {
    const { remove, removeModelOfDestroyedApp } = await removerWith(
      { id: 'system', name: 'system', status: 'healthy', createdAt: 'then' },
      { isKoalasCluster: (id) => id === 'system', koalaMachineId: 'koala-host' },
    );
    const dep = depOn('system');
    expect(await remove(dep)).toEqual({ removed: true });
    expect(removeModelOfDestroyedApp).toHaveBeenCalledWith(dep, 'koala-host');
  });

  it('refuses plainly when the deployment\'s cluster is linked to no machine agent', async () => {
    const { remove, removeModelOfDestroyedApp } = await removerWith(
      { id: 'orphan', name: 'orphan', status: 'healthy', createdAt: 'then' },
    );
    expect(await remove(depOn('orphan'))).toEqual({ removed: false, error: 'its cluster is not linked to a machine agent' });
    expect(removeModelOfDestroyedApp).not.toHaveBeenCalled();
  });
});
