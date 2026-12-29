import {
  StorageAdapter, buildAppEnv, envSettingsOf, modelHfToken, type MachineOfCluster, type Reach,
} from '../infrastructure/index.js';
import { applyApp } from './apply-app.js';
import { appToApply } from './spec-app.js';
import type { ClusterSteps } from './cluster-steps.js';
import { handedReach } from './handed-reach.js';
import { appServiceType, appStackName, NO_STACK_ID, placedOnPool } from '../infrastructure/index.js';
import { ApplicationFailure } from '@temporalio/common';
import { at, listAt, textAt, type AppSettings } from '../platform/index.js';
import type { AppStackArgs } from './stack-args.js';

export interface SyncConfigArgs extends AppSettings, AppStackArgs {
  name: string;
  namespace?: string | undefined;
  clusterId: string;
  reach?: Reach | undefined;
  machine?: MachineOfCluster | undefined;
  clusterName: string;
  strategy: string;
  appType: string;
  webRepo?: string | undefined;
  webTag?: string | undefined;
  dbRepo?: string | undefined;
  dbTag?: string | undefined;
  signInOnly?: boolean | undefined;
}

export interface SyncConfigResult {
  status: string;
  msg: string;
  namespace: string;
}

const podsMadeFrom = (deployments: string): Map<string, string> => new Map(listAt(JSON.parse(deployments), 'items')
  .map((deployment) => [textAt(deployment, 'metadata', 'name') ?? '', JSON.stringify(at(deployment, 'spec', 'template'))]));

const SANITIZE = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

export async function SyncConfigActivity(args: SyncConfigArgs, steps: ClusterSteps, signal?: AbortSignal): Promise<SyncConfigResult> {
  const reach = handedReach(args);
  const kubectl = (argv: string[]) => steps.access.kubectl(reach, argv);
  const logFile = args.logFile;
  const namespace = args.namespace ?? SANITIZE(args.name);

  const physicalName = args.clusterName;
  const kubeconfigPath = await steps.access.kubeconfigOf(reach);

  if (!args.deploymentId) throw ApplicationFailure.nonRetryable(`${args.name} ${NO_STACK_ID}`);
  const deploymentId = args.deploymentId;
  const { renderedSpec, storage } = await appToApply(steps, args, { deploymentId, namespace, reach });
  const storageEnv = StorageAdapter.getStorageEnv(args.appType, args.strategy, storage);

  const env = buildAppEnv({
    ...envSettingsOf(args),
    modelPreDownloaded: args.modelPreDownloaded === true,
    modelImage: args.modelImage,
    gpuResource: args.gpuResource,
    hfToken: modelHfToken(args),
    physicalName,
    strategy: args.strategy,
    namespace,
    deploymentId,
    kubeconfigPath,
    serviceType: appServiceType(placedOnPool(Boolean(steps.access.here.poolName), reach)),
    appType: args.appType,
    webRepo: args.webRepo,
    webTag: args.webTag,
    dbRepo: args.dbRepo,
    dbTag: args.dbTag,
    openaiApiBaseUrl: args.openaiApiBaseUrl,
    ...(args.signInBundle ? { signInBundle: args.signInBundle } : {}),
    ...(renderedSpec ? { renderedSpec } : {}),
    storageEnv,
  });

  const pods = async () => podsMadeFrom(await kubectl(['get', 'deployments', '-n', namespace, '-o', 'json']));
  const before = await pods();
  await applyApp(steps, appStackName(physicalName, deploymentId), { logFile, env }, { what: args.name, reach, namespace, signal });
  const leftAsTheyWere = [...await pods()].filter(([name, made]) => before.get(name) === made).map(([name]) => `deployment/${name}`);
  if (leftAsTheyWere.length > 0) await kubectl(['rollout', 'restart', ...leftAsTheyWere, '-n', namespace]);

  return { status: 'synced', msg: `Config synced and restart triggered for ${args.name}`, namespace };
}
