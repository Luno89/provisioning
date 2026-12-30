import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { Server as SocketServer } from 'socket.io';
import { afterAll } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { untilFound, waiting } from '@koala/provision';
import { watchedRun } from '@koala/engine-core/testing/temporal';
import { engineWorkerSettingsFrom, getTemporalClient, isOff, QUEUES, type Database, type PlatformKeys } from '../../platform/index.js';
import { testIdentityKey } from '../../platform/testing/keys.js';
import { workerWorld } from '../../platform/testing/worker-world.js';
import { AccessRevocations } from '../../platform/services/AccessRevocations.js';
import { mountRouter, type HarnessUser } from '../../platform/routes/test-harness.js';
import { seedAll } from '../../scripts/seed-all.js';
import { startCorpusStandIn } from '../../engine/testing/corpus-stand-in.js';
import { refusalsFail, tokensNotAsked } from '../../engine/testing/run-grants.js';
import { engineCore, startEngineStream, wireEngine, type EngineWiringDeps } from '../../engine/wiring/engine.js';
import { onKoalasCluster } from '../../engine-host/sandboxes/kube.js';
import { RUN_STATE_QUERY, type RunState } from '../../engine-host/temporal/run-cancellation.js';
import { workflowOfRun } from '../../platform/lib/workflow-ids.js';
import { storedFilesFor } from '../../files/wiring/files.js';
import { type AppService, ClusterService, clusterAccessFrom, InfisicalService, InfrastructureService, terraformPlacesFor } from '../../infrastructure/index.js';
import { TemporalBridge } from '../../infrastructure/services/TemporalBridge.js';
import { memoryIndexReachOf } from '../../platform/wiring/dependencies.js';
import { createModelService } from '../../models/wiring/model-wiring.js';
import { createEngineWorker, engineWorkerSetup } from '../../worker-engine.js';
import { GiteaService } from '../services/GiteaService.js';
import { projectReachIn } from '../lib/project-reach.js';
import { projectsCore, wireProjects } from '../wiring/projects.js';
import { wirePresence } from '../wiring/presence.js';
import { startRealGitea, type RealGitea } from './real-gitea.js';

export interface Mailed { ownerId: string; subject: string; text: string }
export interface Pushed { ownerId: string; title: string; body: string }

export interface WiredKoala {
  url: (path: string) => string;
  holdsNothing: string;
  db: Database;
  keys: PlatformKeys;
  gitea: RealGitea;
  revocations: AccessRevocations;
  mailed: Mailed[];
  pushed: Pushed[];
  waitsForAnswer(runId: string): Promise<string[]>;
  asked<T>(by: HarnessUser, ask: () => Promise<T>): Promise<T>;
}

const AWAY = 'http://127.0.0.1:1';

export async function wiredKoala(ownerId: string, email: string): Promise<WiredKoala> {
  const { rootKey, placed, db } = await workerWorld();
  const closers: (() => Promise<unknown>)[] = [];
  afterAll(async () => { for (const close of closers.reverse()) await close(); });
  const gitea = await startRealGitea();
  closers.push(() => gitea.close());
  const holdsNothing = http.createServer((_req, res) => { res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"nothing is held here"}'); });
  await new Promise<void>((listening) => { holdsNothing.listen(0, '127.0.0.1', listening); });
  closers.push(() => new Promise((done) => { holdsNothing.closeAllConnections(); holdsNothing.close(done); }));
  const nothingAt = `127.0.0.1:${(holdsNothing.address() as AddressInfo).port}`;
  const memoryIndex = await startCorpusStandIn();
  closers.push(() => memoryIndex.stop());

  const settings = engineWorkerSettingsFrom({
    ...placed('wired-koala', 'instance'),
    HEALTH_PORT: '0', TEMPORAL_ENGINE_METRICS_PORT: '0', PUBLIC_URL: AWAY, TERRAFORM_STATE: 'local', CERTIFICATES: 'internal',
    INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: ownerId, ROOT_URL: AWAY, ROOT_PUBLIC_KEYS: rootKey, INSTANCE_CLIENT_KEY: testIdentityKey(), INSTANCE_REGISTRATION_TOKEN: 'code', POD_NAME: 'wired-worker-engine',
    GITEA_URL: gitea.url, GITEA_REACHES_KOALA_AT: AWAY, INFISICAL_URL: AWAY,
    MINIO_ENDPOINT: '127.0.0.1:1', MINIO_ROOT_USER: 'nobody', MINIO_ROOT_PASSWORD: 'no-store-is-asked', MINIO_BUCKET: 'no-store',
    KOALA_REGISTRY: nothingAt, KOALA_REGISTRY_PUSH: nothingAt, REGISTRY_PULL_HOST: nothingAt,
    SEARXNG_URL: AWAY, CRAWL4AI_URL: AWAY, CRAWL4AI_API_TOKEN: 'crawl-token', QUICKWIT_URL: memoryIndex.base, QDRANT_URL: memoryIndex.base, QDRANT_API_KEY: memoryIndex.endpoints.vectors.apiKey, TEI_URL: memoryIndex.base, CHECKS_API_URL: `${AWAY}/api`,
  });
  const { keys, role, tenant: services } = settings;
  if (isOff(services.memoryIndex)) throw new Error(services.memoryIndex.off);
  await mkdir(settings.dataDir, { recursive: true });
  await writeFile(path.join(settings.dataDir, '.gitea-admin-password'), gitea.adminPassword, { mode: 0o600 });
  await seedAll(db);
  await db.accounts.saveUser({ id: ownerId, email, twoFactorEnabled: false, emailVerified: true, createdAt: new Date().toISOString() });

  const { dependencies } = await engineWorkerSetup(settings);
  const { worker } = await createEngineWorker(settings, dependencies);
  const working = watchedRun(worker);
  closers.push(async () => { worker.shutdown(); await working.running; });

  const io = new SocketServer(http.createServer());
  const access = clusterAccessFrom(settings.clusters, { role: role.role, clusters: db.infrastructure, dataKey: keys.data });
  const infra = new InfrastructureService(terraformPlacesFor({ off: 'this test runs no Terraform' }, settings.dataDir));
  const models = createModelService({ db, dataKey: keys.data, role, clusters: settings.clusters, endpointRules: { lab: settings.lab }, dependencies });
  const clusters = new ClusterService(db, access, { instanceOwnerId: ownerId });
  const index = memoryIndexReachOf(services.memoryIndex, dependencies);
  const temporalBridge = await new TemporalBridge(db, path.join(settings.dataDir, 'logs'), io, keys.data, clusters, { dependencies, memoryIndex: index }).start();
  const giteaService = new GiteaService(keys.data, { ...services.gitea }, { dataDir: settings.dataDir, registryPullHost: services.registryPullHost, reportsTo: dependencies });
  const infisical = new InfisicalService(keys.data, services.infisical, settings.dataDir, dependencies);
  const revocations = new AccessRevocations();
  const mailed: Mailed[] = [];
  const pushed: Pushed[] = [];

  const core = projectsCore({ db, io, here: settings.clusters.here, dataKey: keys.data, gitea: giteaService, webhooksTo: AWAY, infisical, podName: 'wired-backend', refusals: refusalsFail });
  const level2: { service?: Awaited<ReturnType<typeof wireEngine>>['level2Service'] } = {};
  const engine = engineCore({ db, role, temporalBridge, machines: { choiceProblem: async () => undefined }, checks: () => level2.service, revocations, runTokens: tokensNotAsked(db.engine), models, posted: () => undefined });
  const tenant = Router();
  const wiredProjects: { treeModels?: ReturnType<typeof wireProjects>['treeModels'] } = {};
  const wired = await wireEngine({
    tenant, db, io, port: 1, registry: { none: 'this test builds no workspace images' }, webTools: { settings: {} }, dependencies, memoryIndex: index, role, dataKey: keys.data, core: engine, temporalBridge, models, gitea: giteaService,
    koalasCluster: onKoalasCluster(access, () => access.own().clusterId), access, projectRepos: core.projectRepoService,
    customizations: mock<EngineWiringDeps['customizations']>(), releaseSettings: mock<EngineWiringDeps['releaseSettings']>(),
    treeModels: () => wiredProjects.treeModels!, operatorOnly: (_req, _res, next) => { next(); },
    mail: { toOwner: async (to, message) => { mailed.push({ ownerId: to, ...message }); } },
    push: { toPerson: async (to, { title, body }) => pushed.push({ ownerId: to, title, body }) },
  });
  level2.service = wired.level2Service;
  wiredProjects.treeModels = wireProjects({
    designFiles: { none: 'this test shows no designs' }, documents: wired.documentService,
    tenant, db, io, role, dataKey: keys.data, core, gitea: giteaService, refusals: refusalsFail, setUp: { whenUp: () => undefined }, infra, clusters, apps: mock<AppService>(),
    temporalBridge, models, registry: engine.engineRegistry, runs: engine.engineRuns, runCopies: engine.runCopies, extensions: engine.extensions, evalHost: wired.evalHost,
    workspaceBuilds: engine.workspaceBuilds, workspaceConclusions: engine.workspaceConclusions, workspaceRepos: engine.workspaceRepos, concluded: engine.concluded,
    projectReach: projectReachIn(db.projects), rootToken: undefined, held: undefined, presence: wirePresence({ db, io }),
  }).treeModels;

  const files = storedFilesFor({ db, holdOpen: (tx, projectId) => db.projects.holdOpenIn(tx, projectId), minio: services.minio, workflows: async () => (await getTemporalClient()).workflow, engineTaskQueue: QUEUES.engine, dataDir: settings.dataDir, dependencies });
  const stream = startEngineStream({
    role, io, db, connection: settings, core: engine, models, notices: core.notices, postNotice: core.postNotice,
    workFailures: { runEnded: async () => undefined, workflowFailed: async () => undefined }, storedFiles: files.activities, dependencies, stopsNaming: (what, reason) => { throw new Error(`${what}: ${reason}`); },
  });
  closers.push(() => stream.stop());

  const owner: HarnessUser = { id: ownerId, email };
  const mounted = await mountRouter({ db, prefix: '/', user: owner,claims: { role: 'instance', instanceOwnerId: ownerId }, router: () => tenant });
  closers.push(() => mounted.close());

  const temporal = await getTemporalClient();
  return {
    url: mounted.url, holdsNothing: `http://${nothingAt}`, db, keys, gitea, revocations, mailed, pushed,
    asked: async (by, ask) => {
      mounted.setUser(by);
      try {
        return await ask();
      } finally {
        mounted.setUser(owner);
      }
    },
    waitsForAnswer: (runId) => untilFound(`${runId} to wait for the owner's answer`, async () => {
      const handle = temporal.workflow.getHandle(workflowOfRun(runId));
      const { status } = await handle.describe();
      if (status.name !== 'RUNNING') throw new Error(`${runId} ended ${status.name} before it asked`);
      const state = await handle.query<RunState>(RUN_STATE_QUERY);
      return state.waitsFor?.length ? state.waitsFor : waiting(`it is at ${JSON.stringify(state)}`);
    }),
  };
}
