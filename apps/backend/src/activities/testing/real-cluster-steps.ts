import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { KUBE_TOOLS } from '@koala/provision';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { ClusterAccess, InfrastructureService, terraformPlacesFor } from '../../infrastructure/index.js';
import { InfisicalService } from '../../infrastructure/services/InfisicalService.js';
import type { PrivateCluster } from '../../infrastructure/testing/private-cluster.js';
import { GiteaService } from '../../projects/services/GiteaService.js';
import { mongoTarget } from '../../platform/lib/mongo-target.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import type { ClusterSteps } from '../cluster-steps.js';

export function realClusterSteps(k3s: Pick<PrivateCluster, 'account'>, app: string, chartSources?: string): { access: ClusterAccess; steps: ClusterSteps } {
  const access = new ClusterAccess({
    here: { koalaMachineId: 'dev1', root: false },
    folder: mkdtempSync(path.join(tmpdir(), `koala-${app.toLowerCase()}-`)),
    processes: nodeProcesses,
    streams: nodeStreams,
    tools: KUBE_TOOLS,
    serviceAccount: k3s.account,
    chartSources,
  });
  return {
    access,
    steps: {
      access,
      infra: new InfrastructureService(terraformPlacesFor({ kind: 'local' }, testDataDir(), chartSources)),
      gitea: new GiteaService('integration-key' as never, { none: `${app} is not built in Gitea` }, { dataDir: testDataDir() }),
      infisical: new InfisicalService('integration-key' as never, { none: `${app} keeps no secrets in Infisical` }, testDataDir()),
      database: { mongo: mongoTarget(process.env), dataKey: 'integration-key' },
      machineMetricsUrl: { off: 'this test deploys to no other machine' },
      edgeFrom: { off: 'this test deploys to no other machine' },
    },
  };
}
