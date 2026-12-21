#!/usr/bin/env node
import { dirname } from 'path';
import { fileURLToPath } from 'url';

import { DeployAppActivity, type DeployAppArgs } from './activities/DeployAppActivity.js';
import { CheckWorkloadActivity, type CheckWorkloadArgs } from './activities/CheckWorkloadActivity.js';
import { DestroyAppActivity, type DestroyAppArgs } from './activities/DestroyAppActivity.js';
import { ResizeDiskActivity, type ResizeDiskArgs } from './activities/ResizeDiskActivity.js';
import { SyncConfigActivity, type SyncConfigArgs } from './activities/SyncConfigActivity.js';
import { PushOpenWebUiSettingsActivity, type PushOpenWebUiSettingsArgs } from './activities/PushOpenWebUiSettingsActivity.js';
import { DownloadModelActivity, type DownloadModelArgs } from './activities/DownloadModelActivity.js';
import { VerifyGpuRuntimeActivity, type VerifyGpuRuntimeArgs } from './activities/VerifyGpuRuntimeActivity.js';
import { RunPipelineActivity, type RunPipelineArgs } from './activities/RunPipelineActivity.js';
import {
  ApplyAppSignInActivity, EnsureAppSignInActivity, RevokeAppClientsActivity,
  type AppHttpAt, type AppSignInService, type ApplyAppSignInArgs, type EnsureAppSignInArgs, type RevokeAppClientsArgs,
} from './activities/AppSignInActivities.js';
import { dependencyFetch } from '@koala/engine-core/http';
import type { ClusterSteps } from './activities/cluster-steps.js';
import type { StartupTold } from './activities/startup-told.js';
import type { InfrastructureStore } from './infrastructure/index.js';
import { ProvisionPieceActivity, recordedLines, type GpuReports, type ProvisionLines, type ProvisionPieceRun, type ProvisionPlace } from './activities/ProvisionPieceActivity.js';
import { type ClusterWorkerSettings, createWorkerLogger, clusterWorkerSettingsFrom, isOff, telemetrySettings } from './platform/index.js';
import { hostname } from 'node:os';
import { appServiceHttp, clusterAccessFrom, InfisicalService, sharedClusterProxy, InfrastructureService, koalasClusterId, NO_CLUSTER_OF_ITS_OWN, ownClusterAnswers, ProvisionAsks, SetUpPieces, StateLocks, terraformPlacesFor, type Provisioner } from './infrastructure/index.js';
import { nodeRunner } from './platform/index.js';
import { GiteaService, ProjectRepoService } from './projects/index.js';
import { instanceRootClientFor, workerAppSignIn } from './instances/wiring/sign-in.js';
import { startTelemetry } from '@koala/engine-core/telemetry-sdk';
import { Context } from '@temporalio/activity';
import { checkServices } from './platform/wiring/dependencies.js';
import { backendWorkerOnceTemporalAnswers } from './worker-interceptors.js';
import { QUEUES } from './platform/index.js';
import { HUGGING_FACE, reportedGpus, reportHuggingFaceTo } from './infrastructure/index.js';
import { connectedWorker, runAsProgram } from './worker-program.js';
import { createFrozenWorkActivities, temporalProjectWork } from './activities/DeleteProjectActivities.js';
import { KoalaPods, WorkerRestart } from './infrastructure/index.js';
import { getTemporalClient } from './platform/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const logger = createWorkerLogger('cluster-worker');

export interface ClusterSetup {
  place: ProvisionPlace;
  gpuReports: GpuReports;
  lines: ProvisionLines;
  provisioner: Provisioner;
  appSignIn: AppSignInService;
  appHttp: AppHttpAt;
  startups: StartupTold;
}

export const startupsOn = (store: Pick<InfrastructureStore, 'patchDeploymentHealth'>): StartupTold => ({
  tell: (deploymentRecordId, startup) => store.patchDeploymentHealth(deploymentRecordId, { startup }),
});

export const clusterActivities = (steps: ClusterSteps, setup: ClusterSetup, huggingFace: string = HUGGING_FACE) => ({
      DeployAppActivity: (args: DeployAppArgs) => DeployAppActivity(args, { ...steps, provisioner: setup.provisioner }, Context.current().cancellationSignal),
      CheckWorkloadActivity: (args: CheckWorkloadArgs) => CheckWorkloadActivity(args, { ...steps, startups: setup.startups }),
      DestroyAppActivity: (args: DestroyAppArgs) => DestroyAppActivity(args, steps),
      ResizeDiskActivity: (args: ResizeDiskArgs) => ResizeDiskActivity(args, steps, Context.current().cancellationSignal),
      SyncConfigActivity: (args: SyncConfigArgs) => SyncConfigActivity(args, steps, Context.current().cancellationSignal),
      PushOpenWebUiSettingsActivity: (args: PushOpenWebUiSettingsArgs) => PushOpenWebUiSettingsActivity(args, steps),
      DownloadModelActivity: (args: DownloadModelArgs) => DownloadModelActivity(args, { ...steps, startups: setup.startups }, huggingFace),
      VerifyGpuRuntimeActivity: (args: VerifyGpuRuntimeArgs) => VerifyGpuRuntimeActivity(args, { access: steps.access, provisioner: setup.provisioner }),
      RunPipelineActivity: (args: RunPipelineArgs) => RunPipelineActivity(args, steps),
      ProvisionPieceActivity: (run: ProvisionPieceRun) => ProvisionPieceActivity(run, { steps, place: setup.place, gpuReports: setup.gpuReports, lines: setup.lines, attempt: Context.current().info.attempt, signal: Context.current().cancellationSignal }),
      EnsureAppSignInActivity: (args: EnsureAppSignInArgs) => EnsureAppSignInActivity(args, setup.appSignIn),
      ApplyAppSignInActivity: (args: ApplyAppSignInArgs) => ApplyAppSignInActivity(args, { ...steps, appHttp: setup.appHttp }, setup.appSignIn),
      RevokeAppClientsActivity: (args: RevokeAppClientsArgs) => RevokeAppClientsActivity(args, setup.appSignIn),
});

export async function startClusterWorker(settings: ClusterWorkerSettings) {
  logger.keepIn(settings.dataDir);
  const telemetry = startTelemetry(telemetrySettings(settings, 'koala-worker-cluster'));
  const access = clusterAccessFrom(settings.clusters, { role: settings.role.role });
  const { dependencies, db } = await connectedWorker(settings, telemetry, access);
  access.reportTo(dependencies);
  dependencies.checkWith('cluster', ownClusterAnswers(access));
  const dataKey = settings.keys.data;
  const steps: ClusterSteps = {
    access,
    infra: new InfrastructureService(terraformPlacesFor(settings.terraform, settings.dataDir, settings.clusters.chartSources), nodeRunner, new StateLocks({ access, target: () => access.own(), here: hostname() })),
    gitea: new GiteaService(dataKey, settings.gitea, { dataDir: settings.dataDir, registryPullHost: settings.registryPullHost, reportsTo: dependencies }),
    infisical: new InfisicalService(dataKey, settings.infisical, settings.dataDir, dependencies),
    database: { mongo: settings.mongo, dataKey },
    machineMetricsUrl: settings.machineMetricsUrl,
    edgeFrom: settings.edgeFrom,
  };

  reportHuggingFaceTo(dependencies);
  checkServices(dependencies, { huggingFace: true, gitea: settings.gitea.url, infisical: settings.infisical.url, root: settings.role.instance?.rootUrl });
  void dependencies.start();
  const koalaClusterId = koalasClusterId(settings.clusters.here);
  const setUp = new SetUpPieces(koalaClusterId ? { store: db.infrastructure, clusterId: koalaClusterId } : { off: NO_CLUSTER_OF_ITS_OWN }, (line) => console.warn(line));
  await setUp.follow();
  setUp.whenUp('gitea', 'revoking the Gitea tokens gone pods left', () => {
    void new ProjectRepoService(db, steps.gitea, dataKey, undefined, { refusals: dependencies }).keepRevokingLeftovers(new KoalaPods({ access, target: () => access.own(), namespace: settings.podNamespace }));
  });
  const queue = QUEUES.cluster;
  const { address } = settings.temporal;
  logger.info(`[ClusterWorker] Starting — taskQueue=${queue}, address=${address}`);

  const root = instanceRootClientFor({ role: settings.role, client: settings.client, publicUrl: settings.publicUrl });
  const appSignIn = workerAppSignIn({ role: settings.role, root, db, dataKey, dependency: dependencies });
  if (isOff(appSignIn)) throw new Error(`the cluster worker cannot start: ${appSignIn.off}`);

  const worker = await backendWorkerOnceTemporalAnswers(settings, { tag: '[ClusterWorker]', logger, dependencies }, {
    subject: 'koala-worker-cluster',
    taskQueue: queue,
    activities: {
      ...clusterActivities(steps, {
        place: { koalaNamespace: settings.podNamespace, pool: Boolean(settings.clusters.here.poolName), dataDir: settings.dataDir, crawl4aiToken: settings.crawl4aiToken, qdrantApiKey: settings.qdrantApiKey },
        gpuReports: (clusterId, stop, say) => reportedGpus(db.infrastructure, clusterId, stop, say),
        lines: recordedLines(db.infrastructure),
        provisioner: new ProvisionAsks({ store: db.infrastructure, koala: settings.koala }),
        appSignIn,
        appHttp: appServiceHttp(sharedClusterProxy(access), dependencyFetch),
        startups: startupsOn(db.infrastructure),
      }, settings.tests.huggingFaceUrl),
      ...createFrozenWorkActivities({
        work: temporalProjectWork(() => getTemporalClient()),
        workers: new WorkerRestart({ access, target: () => access.own(), namespace: settings.podNamespace }),
        machines: () => db.machines.getLocalAgentDevices(),
        machineGone: (deviceId, stop) => db.machines.untilDeviceGone(deviceId, stop),
      }),
    },
  });

  return { worker, steps, telemetry };
}

runAsProgram(import.meta.url, {
  tag: '[ClusterWorker]',
  logger,
  settingsFrom: clusterWorkerSettingsFrom,
  start: startClusterWorker,
  listening: () => 'Listening for app deployment tasks',
});
