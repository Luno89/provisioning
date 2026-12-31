import type { WorkflowClient } from '@temporalio/client';
import type { Server as SocketServer } from 'socket.io';
import { PROVISIONING_CHANGED, SETUP_AGAIN_ASKED } from '@koala/engine-core/koala-install';
import { rolledOut } from '@koala/provision';
import { isOff, type Database, type Off } from '../../platform/index.js';
import { engineProvisionRuns } from '../../engine-host/provision-runs.js';
import { userRoom } from '../../engine-host/temporal/stream-worker.js';
import type { RunStarter } from '../../engine-host/registries/run-starter.js';
import type { Mounts } from '../../platform/index.js';
import { PROVISION_AGENT } from '../../extensions/provision/names.js';
import { koalaRolledOut, koalaRolloutResources } from '../lib/koala-rollout.js';
import { provisioningRouter } from '../routes/provisioning.js';
import { Provisioning, type ProvisionRoot, type SetupCpuControl } from '../services/Provisioning.js';
import { SetupCpu } from '../services/SetupCpu.js';
import type { ClusterAccess } from '../services/ClusterAccess.js';
import type { DependencyWaits, DeploymentMetadata } from '../../platform/index.js';

export interface ProvisioningWiringDeps {
  tenant: Mounts;
  db: Database;
  io: SocketServer;
  runs: Pick<RunStarter, 'start'>;
  dependencies: DependencyWaits;
  temporal: { isReady(): boolean; connected(): Promise<void>; client: { workflow: Pick<WorkflowClient, 'getHandle' | 'withAbortSignal'> } };
  root: ProvisionRoot;
  koala: { ownerId: string; clusterId: string; revision: number } | Off;
  cpu: (clusterId: string) => SetupCpuControl;
  ready?: ((signal: AbortSignal) => Promise<void>) | undefined;
}

export function wireProvisioning(deps: ProvisioningWiringDeps): Provisioning | Off {
  const { koala } = deps;
  if (isOff(koala)) {
    deps.tenant.use('/api/infrastructure/provisioning', provisioningRouter({ provisioning: koala }));
    return koala;
  }
  const provisioning = new Provisioning({
    store: deps.db.infrastructure,
    runs: engineProvisionRuns({ runs: deps.runs, client: () => (deps.temporal.isReady() ? deps.temporal.client.workflow : undefined), connected: () => deps.temporal.connected(), agent: PROVISION_AGENT }),
    dependencies: deps.dependencies,
    root: deps.root,
    koala,
    cpu: deps.cpu(koala.clusterId),
    ...(deps.ready ? { ready: deps.ready } : {}),
    changed: (ownerId, view) => { deps.io.to(userRoom(ownerId)).emit(PROVISIONING_CHANGED, view); },
    log: (line) => console.warn(line),
  });
  deps.tenant.use('/api/infrastructure/provisioning', provisioningRouter({ provisioning }));
  void provisioning.start().catch((err: Error) => console.error(`[provisioning] Koala could not start setting itself up for chart revision ${koala.revision}: ${err.message}`));
  return provisioning;
}

export interface RootHeard {
  hear(event: string, handler: () => void): void;
}

export function wireSetupAgain(root: RootHeard, provisioning: Pick<Provisioning, 'rootAsked'>): void {
  const check = (): void => {
    provisioning.rootAsked().catch((err: Error) => console.warn(`[provisioning] whether root asks this Koala to set itself up again could not be checked: ${err.message}; root tells it again`));
  };
  root.hear(SETUP_AGAIN_ASKED, check);
  root.hear('connect', check);
}

export interface SetupCpuParts {
  access: Pick<ClusterAccess, 'kubectl' | 'own'>;
  namespace: string;
  deployments: { getDeployments(): Promise<Pick<DeploymentMetadata, 'clusterId' | 'status'>[]> };
  freeCpu: (clusterId: string) => Promise<{ freeCores: number; measuredSeconds: number }>;
}

export const appsUp = (deployments: readonly Pick<DeploymentMetadata, 'clusterId' | 'status'>[], clusterId: string): number =>
  deployments.filter((deployment) => deployment.clusterId === clusterId && (deployment.status === 'running' || deployment.status === 'unhealthy')).length;

export const setupCpuFor = (parts: SetupCpuParts) => (clusterId: string): SetupCpuControl => new SetupCpu({
  access: parts.access,
  target: parts.access.own(),
  namespace: parts.namespace,
  appsRunning: async () => appsUp(await parts.deployments.getDeployments(), clusterId),
  freeCpu: () => parts.freeCpu(clusterId),
});

export interface KoalaRolloutWaitParts {
  access: Pick<ClusterAccess, 'chartCluster' | 'own'>;
  namespace: string;
  log?: ((line: string) => void) | undefined;
}

export const koalaRolloutWaitFor = (parts: KoalaRolloutWaitParts) => async (signal: AbortSignal): Promise<void> => {
  const log = parts.log ?? ((line: string) => console.warn(line));
  await rolledOut(
    parts.access.chartCluster(parts.access.own()),
    'this revision\'s backend and workers to finish replacing old pods before setup starts',
    koalaRolloutResources(parts.namespace),
    koalaRolledOut,
    (waiting) => log(`[provisioning] waiting to start setup: ${waiting}`),
    signal,
  );
};
