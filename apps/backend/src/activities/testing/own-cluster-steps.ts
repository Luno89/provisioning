import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KUBE_TOOLS } from '@koala/provision';
import { ClusterAccess, InfrastructureService, terraformPlacesFor } from '../../infrastructure/index.js';
import type { ServiceAccount } from '../../infrastructure/lib/cluster-places.js';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import type { ClusterSteps } from '../cluster-steps.js';
import type { ProvisionPlace } from '../ProvisionPieceActivity.js';

const NO_OTHER_MACHINE = 'this test sets up no other machine';

export function ownClusterSteps(account: ServiceAccount, folder: string): { steps: Pick<ClusterSteps, 'access' | 'infra' | 'database' | 'machineMetricsUrl' | 'edgeFrom'>; place: ProvisionPlace } {
  const access = new ClusterAccess({
    here: { koalaMachineId: 'desk', root: false },
    folder: mkdtempSync(join(tmpdir(), folder)),
    processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: account,
  });
  const dataDir = testDataDir();
  mkdirSync(dataDir, { recursive: true });
  return {
    steps: {
      access,
      infra: new InfrastructureService(terraformPlacesFor({ kind: 'local' }, dataDir)),
      database: { mongo: { uri: 'mongodb://unused', dbName: 'unused' }, dataKey: 'unused' },
      machineMetricsUrl: { off: NO_OTHER_MACHINE },
      edgeFrom: { off: NO_OTHER_MACHINE },
    },
    place: { koalaNamespace: 'nowrinkles', pool: false, dataDir, crawl4aiToken: 'crawlToken40', qdrantApiKey: 'qdrantKey40' },
  };
}
