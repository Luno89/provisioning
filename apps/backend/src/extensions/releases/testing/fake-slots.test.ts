import { memorySlotCluster } from './fake-slots.js';
import { slotClusterContract } from './slot-cluster-contract.js';

slotClusterContract(async () => ({
  cluster: memorySlotCluster(async () => undefined),
  target: { clusterId: 'machine-dev', clusterName: 'dev', provider: 'machine', namespace: 'shop', release: 'shop' },
  source: { owner: 'bo', repo: 'shop', commit: 'one' },
}));
