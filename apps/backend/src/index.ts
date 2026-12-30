import { memoryIndexOf, nodeRunner, projectsOnly, QUEUES, reportingFetch, type PeopleChange } from './platform/index.js';
import { getModelRateLimiterSnapshot } from '@koala/agent-engine';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fsSync from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer } from 'http';
import { hostname } from 'os';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { Server as SocketServer } from 'socket.io';

import { authRouter, AuthService, devicesFor, interactionRouter, loadBreachedPasswords, owedEventsIn, OwnerRemoval, passwordRouter, PasswordService, SecurityEvents, SecurityHappenings, SecurityMailer, SignInProviders, signInsSeenFor, temporalRemovalWorkflows, wireOwnerRemoval } from './accounts/index.js';
import helmet from 'helmet';
import { CSP_REPORT_LIMIT, CSP_REPORT_PATH, cspHeader, violationLine, crossSiteRefusal, foreignOrigin, MetricsService, JSON_LIMITS, jsonLimitFor, RATE_LIMITS, ruleFor, countedAgainst,
  getTemporalClient, resolveOwnersWith, refuseWorkWith, deletingMarksIn, PayloadStorageService, createAuth, inFlightLimit, keepTrying, stopsNamingWith, asyncRoute, errorResponder,
  TEMPORAL_JWKS_PATH, temporalTls, temporalTlsProblem, temporalKeysRouter, readinessRouter,
  claimSettingsFrom, createDatabase, sharedPayloadBlobs, type Database, migrateLegacyOwnership, operatorsFromAdmins, ownUnownedProjects, decryptValue,
  AccessRevocations, browserSessionsFor, SessionSockets, signsInThroughRoot, servesTenants, holdsAccounts, MailService, telemetrySettings, firstAdminSetup, inClusterSlices, runOnce, fenceRecordsDropped,
  backendSettingsFrom, connectTemporalAs, isOff, keepPayloadsIn, SettingsError, type BackendSettings } from './platform/index.js';
import { startTelemetry } from '@koala/engine-core/telemetry-sdk';
import { dependencyFetch, takesConnection } from '@koala/engine-core/http';
import { checkServices, collectorAnswers, dependencyStatesFor, memoryIndexReachOf, reportCollectorTo } from './platform/wiring/dependencies.js';
import { rateLimit } from 'express-rate-limit';
import { wireReleases } from './releases/wiring/releases.js';
import { archiveOldFilesOnce, keepStoredFilesSwept, storedFilesFor, storyDropsFor, wireFiles } from './files/wiring/files.js';
import { appModelRemover, machineBundle as newMachineBundle, machineGatewayTls, wireMachines } from './machines/wiring/machines.js';
import { wireMonitoring } from './monitoring/wiring/monitoring.js';
import { wireInfrastructure } from './infrastructure/wiring/infrastructure.js';
import { wireAccounts } from './accounts/wiring/accounts.js';
import { hearPeopleChanged, heldOnProjectThrough, InstanceSide, renewedWhenRootSays, wireInstances } from './instances/wiring/instances.js';
import { appAccountsKept, appReach, handsOver, instanceAppSignIn, machineTokensCheckedBy, rootProviderFor, SignInFollowing, rootSignInFor, rootTokenOf, rootWebSignInFor, runBearersFor, toOwnProvider } from './instances/wiring/sign-in.js';
import { projectsCore, wireProjects } from './projects/wiring/projects.js';
import { wirePresence } from './projects/wiring/presence.js';
import { refuseWebhookOfDeletingProjects, refuseWorkOfDeletingProjects } from './projects/wiring/deleting-refusals.js';
import { engineCore, wireEngine, startEngineStream } from './engine/wiring/engine.js';
import { EgressRefusals, RunTokens } from './engine/index.js';
import { wireSockets } from './machines/wiring/sockets.js';
import { ignore } from '@koala/engine-core/failures';
import { NotPlacedApps, workFailuresFor, wireRunning } from './infrastructure/wiring/running.js';
import { koalaRolloutWaitFor, wireProvisioning, wireSetupAgain } from './infrastructure/wiring/provisioning.js';
import { wireHome } from './home/wiring/home.js';
import { wireActions } from './engine/wiring/actions.js';
import { PRUNE_FIRST_DELAY_MS, PRUNE_INTERVAL_MS } from './engine-host/sandboxes/prune-images.js';
import { onKoalasCluster } from './engine-host/sandboxes/kube.js';
import { runClosedVia, runLifeVia } from './engine-host/temporal/run-cancellation.js';
import { notifyConversationMessage } from './engine-host/temporal/stream-worker.js';
import { askDevice, dropDevice, localAgentStatus, tellDevice, machineTelemetry } from './machines/index.js';
import { machineSides } from './machines/wiring/sides.js';
import { type AppOAuthClients, type AppSignIn, EdgeAuthService, edgeAuthRouter, generateIdentityKey, identityKeysFrom, IdentityService, INTERACTION_PATH, InstanceReach, InstanceReporter, OIDC_PATH, OwnerApiClients, START_PATH } from './instances/index.js';
import { modelsRouter, ModelService, servedWindowsOverHttp, toolCallParsersRouter } from './models/index.js';
import { createToolCallParsers } from './models/wiring/model-wiring.js';

import {
  InfrastructureService, StateLocks, ClusterService, clusterAccessFrom, ownClusterAnswers, rootClusterAnswers, AppService, RegistryService,
  AppExposureService, PLACED_AT_NEXT_START, VpsCatalogService, WorkerService, sharedClusterProxy, CredentialService, InfisicalService,
  HeadscaleService, BUILD_TOKENS_MIGRATION, cleanUpBuildTokens, MEMORY_INDEX_APPS_MIGRATION, removeMemoryIndexApps, pullSecretWriter, ovhSubsidiaryOf, terraformPlacesFor, koalaPlace, koalasClusterId, NO_CLUSTER_OF_ITS_OWN, SetUpPieces, setupCpuFor, vpsCatalogAdapters,
  reportHuggingFaceTo, execInAppPods, appServiceHttp,
} from './infrastructure/index.js';
import { TemporalBridge } from './infrastructure/services/TemporalBridge.js';
import { Runtime } from '@temporalio/worker';
import { COLLABORATOR_REACHES, GiteaService, projectReachIn, pushToBuild } from './projects/index.js';

import { seedAll } from './scripts/seed-all.js';
import { collectorEndpoint, collectorSink, freeCpuThrough, NotificationService, PushService, vapidKeysFrom, vapidSubject, webPushSend } from './monitoring/index.js';
import { stopBackend } from './platform/wiring/shutdown.js';
import { openRoutesOf } from './open-routes.js';
import { appsToName } from './projects/index.js';
import { socketsFollowRenewals } from './platform/wiring/renewal-sockets.js';
import { socketsEndAfterSessions } from './platform/wiring/revocation-sockets.js';
import { socketsHearDependencies } from './platform/wiring/dependency-sockets.js';

const startsHere = process.env.NODE_ENV !== 'test';
if (startsHere) dotenv.config({ quiet: true });

export async function bootstrap(): Promise<{ app: express.Application; io: SocketServer; temporalBridge?: TemporalBridge; db: Database; settings: BackendSettings }> {
  const settings = backendSettingsFrom(process.env);

  const telemetry = startTelemetry(telemetrySettings(settings, 'koala-backend'));
  const dependencies = dependencyStatesFor(settings, { where: settings.role.instance ? { root: settings.role.instance.rootUrl } : {} });
  reportCollectorTo(telemetry, dependencies);
  const plaintext = temporalTlsProblem(settings.temporal);
  if (plaintext) throw new Error(plaintext);
  connectTemporalAs(settings);
  keepPayloadsIn(settings.mongo);
  const app = express();
  const httpServer = createServer(app);
  httpServer.requestTimeout = 0;
  const { port, production } = settings;

  const PUBLIC_URL = settings.publicUrl;

  const APP_URL = settings.appUrl;

  const corsAllowed = new Set([PUBLIC_URL, APP_URL]);
  const originAllowed = (origin: string | undefined): boolean =>
    !origin || corsAllowed.has(origin.replace(/\/$/, ''));

  const ours = settings.origins;
  const io = new SocketServer(httpServer, {
    allowRequest: (req, callback) => {
      const refused = foreignOrigin({ host: req.headers.host, origin: req.headers.origin, fetchSite: req.headers['sec-fetch-site'] as string | undefined }, ours);
      callback(refused ?? null, !refused);
    },
    cors: {
      origin: (origin, cb) => cb(null, originAllowed(origin)),
      credentials: true,
    },
  });

  const keys = settings.keys;
  const db = createDatabase({ mongo: settings.mongo, dataKey: keys.data });
  db.reportReachTo(dependencies);
  dependencies.checkWith('mongo', () => db.ping());
  await db.init();
  resolveOwnersWith(async (owner) => (await db.accounts.getUserById(owner))?.space?.person ?? owner);
  refuseWorkWith(deletingMarksIn(db));
  const { role } = settings;
  const claimSettings = claimSettingsFrom(role);
  await operatorsFromAdmins(db, new Date().toISOString());
  await migrateLegacyOwnership(db, claimSettings, new Date().toISOString());
  await runOnce(db.platform, 'projects-owned', new Date().toISOString(), () => ownUnownedProjects(db, claimSettings));
  await runOnce(db.platform, 'project-roles-given', new Date().toISOString(), () => db.projects.giveProjectsRoles());
  await runOnce(db.platform, 'project-members-become-shares', new Date().toISOString(), () => db.accounts.moveProjectMembersToShares());
  await fenceRecordsDropped(db.platform, new Date().toISOString());
  await runOnce(db.platform, 'apps-name-their-project', new Date().toISOString(), async () => {
    const named = appsToName(await db.projects.getProjects(), await db.infrastructure.getDeployments());
    for (const { deploymentId, projectId } of named) await db.infrastructure.saveDeploymentInfo({ id: deploymentId, gitappProjectId: projectId });
    return { named: named.length };
  });
  await runOnce(db.platform, MEMORY_INDEX_APPS_MIGRATION, new Date().toISOString(), () => removeMemoryIndexApps(db.infrastructure));
  await seedAll(db);

  const revocations = new AccessRevocations();
  const instanceReach = new InstanceReach(settings.reach);
  const webKeys = identityKeysFrom(generateIdentityKey());
  const machineTokens = machineTokensCheckedBy(() => machineAccounts);
  await runOnce(db.platform, 'drop-mongo-root-rsa-key', new Date().toISOString(), async () => {
    const held = await db.instances.oidcFind('RootSigningKey', 'rs256');
    if (!held) return { removed: 0 };
    await db.instances.oidcDestroy('RootSigningKey', 'rs256');
    return { removed: 1 };
  });
  const rootProvider = rootProviderFor({ role, publicUrl: PUBLIC_URL, keys, db, proxied: production, reach: instanceReach, webKeys, machineTokens, signIns: { signedIn: (req, res, who) => signInsSeen.signedIn(req, res, who) } });
  if (rootProvider) revocations.listen((revoked) => rootProvider.revoke(revoked));
  const browserSessions = browserSessionsFor(role.role, PUBLIC_URL, { store: db.platform, secret: keys.session });
  const servedAt = (): string => {
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('root reaches its own provider only once it is listening');
    return `http://127.0.0.1:${address.port}`;
  };
  const instanceSignIn = (): ReturnType<typeof rootWebSignInFor> => {
    const made = rootSignInFor({ role, client: settings.instance?.client, keys, db, revocations, publicUrl: PUBLIC_URL, sessions: browserSessions, dependency: dependencies });
    if (!made) throw new Error('this instance was given no client of root to sign people in with');
    return made;
  };
  const rootSignIn = signsInThroughRoot(role.role)
    ? instanceSignIn()
    : rootWebSignInFor({ publicUrl: PUBLIC_URL, webKeys, keys, db, revocations, reach: toOwnProvider(servedAt), sessions: browserSessions, dependency: dependencies });
  const rootToken = rootTokenOf(rootSignIn);
  const metrics = new MetricsService({ token: isOff(settings.metricsToken) ? undefined : settings.metricsToken, role: role.role });
  const mail = new MailService({
    way: settings.mail,
    emailOf: async (ownerId) => (await db.accounts.getUserById(ownerId))?.email,
    rootToken,
  });
  const vapid = vapidKeysFrom(typeof keys.data === 'string' ? keys.data : keys.data.current);
  const push = new PushService({ store: db.monitoring, vapid, send: webPushSend(vapid, vapidSubject(settings.mail.kind === 'smtp' ? settings.mail.from : undefined, PUBLIC_URL)), log: (message) => console.warn(message) });
  const notifications = new NotificationService({ store: db.monitoring, mail, push, publicUrl: PUBLIC_URL, atRoot: role.role === 'root', log: (message) => console.warn(message) });
  const tenants = servesTenants(role);
  const koalaClusterId = koalasClusterId(settings.clusters.here);
  const setUp = new SetUpPieces(koalaClusterId ? { store: db.infrastructure, clusterId: koalaClusterId } : { off: NO_CLUSTER_OF_ITS_OWN }, (line) => console.warn(line));
  await setUp.follow();
  const engineTaskQueue = QUEUES.engine;
  const tenantServices = settings.tenant;
  const instanceFiles = tenantServices ? storedFilesFor({ db, holdOpen: (tx, projectId) => db.projects.holdOpenIn(tx, projectId), minio: tenantServices.minio, workflows: async () => (await getTemporalClient()).workflow, engineTaskQueue, dataDir: settings.dataDir, dependencies }) : undefined;
  const tenant: express.Router = tenants ? (app as unknown as express.Router) : express.Router();
  const identity = new IdentityService(role, db);
  console.log(`🧭 Running as ${role.role}${role.instance ? ` (instance ${role.instance.id}, owned by ${role.instance.ownerId})` : ''}`);
  const clusterAccess = clusterAccessFrom(settings.clusters, { role: role.role, clusters: db.infrastructure, dataKey: keys.data });
  clusterAccess.reportTo(dependencies);
  dependencies.checkWith('cluster', role.role === 'root' ? rootClusterAnswers(clusterAccess, takesConnection) : ownClusterAnswers(clusterAccess));
  const infraService = new InfrastructureService(terraformPlacesFor(settings.terraform, settings.dataDir, settings.clusters.chartSources), nodeRunner, new StateLocks({ access: clusterAccess, target: () => clusterAccess.own(), here: hostname() }));
  const koalasCluster = (): string => clusterAccess.own().clusterId;
  const clusterService = new ClusterService(db, clusterAccess, { instanceOwnerId: role.instance?.ownerId });
  const appService = new AppService(db, clusterService);
  const registryService = new RegistryService(db);
  const instanceSide = new InstanceSide(role, { edge: settings.instance?.edge ?? { off: `${role.role} runs no edge; an instance does` }, unreachableAfterMs: settings.tests.unreachableAfterMs }, rootToken);
  instanceSide.watchRoot((ownerId, message) => push.toPerson(ownerId, message), dependencies);
  const koalaOwner = role.instance?.ownerId;
  const peopleRenewed = koalaOwner ? renewedWhenRootSays(browserSessions, rootSignIn, dependencies) : undefined;
  if (koalaOwner && peopleRenewed) hearPeopleChanged(instanceSide, io, koalaOwner, peopleRenewed);
  const instanceReporter = role.role === 'instance' && role.instance && rootToken
    ? new InstanceReporter({ root: { url: role.instance.rootUrl, instanceId: role.instance.id, token: rootToken } })
    : undefined;
  let appOAuthClients: AppOAuthClients | undefined;
  let appSignIn: AppSignIn | undefined;
  const signInFollowing = new SignInFollowing();
  const notPlacedApps = new NotPlacedApps();
  const appExposureService = new AppExposureService(db, clusterService, io, {
    edge: instanceSide.edge,
    groupOf: async (dep) => (dep.gitappProjectId ? db.projects.getProjectGroup(dep.gitappProjectId) : undefined),
    domain: () => (isOff(settings.ingressDomain) ? undefined : settings.ingressDomain),
    authBackend: `127.0.0.1:${port}`,
    signIn: () => appSignIn,
    onSignInChanged: signInFollowing.changed,
    onNotPlaced: notPlacedApps.notPlaced,
  });
  const clusterProxyService = sharedClusterProxy(clusterAccess);
  const telemetrySink = collectorSink({
    otlpEndpoint: settings.telemetry.otlpEndpoint,
    proxy: clusterProxyService,
    koalasCluster,
  });
  telemetry.exportTo(telemetrySink);
  dependencies.checkWith('collector', collectorAnswers(settings.telemetry.otlpEndpoint ? () => settings.telemetry.otlpEndpoint : collectorEndpoint({ proxy: clusterProxyService, koalasCluster })));
  const gitea = tenantServices?.gitea;
  const giteaService = new GiteaService(keys.data, gitea ?? { none: `${role.role} keeps no repositories, so it reaches no Gitea` }, { dataDir: settings.dataDir, registryPullHost: tenantServices?.registryPullHost, reportsTo: dependencies });
  const infisicalService = new InfisicalService(keys.data, tenantServices ? tenantServices.infisical : { none: `${role.role} keeps no project's secrets, so it reaches no Infisical` }, settings.dataDir, dependencies);
  if (tenantServices) reportHuggingFaceTo(dependencies);
  checkServices(dependencies, {
    huggingFace: Boolean(tenantServices),
    ovhcloud: Boolean(tenantServices),
    twilio: !isOff(settings.twilio),
    gitea: gitea?.url,
    infisical: tenantServices?.infisical.url,
    minio: tenantServices?.minio,
    registryPush: tenantServices?.registry.push,
    webTools: tenantServices?.webTools,
    memoryIndex: tenantServices?.memoryIndex,
  });
  const core = projectsCore({ db, push, io, here: settings.clusters.here, dataKey: keys.data, gitea: giteaService, webhooksTo: tenants ? gitea?.reachesKoalaAt : undefined, infisical: infisicalService, podName: settings.instance?.podName, refusals: dependencies });
  const { projectRepoService, channels, notices, postNotice, projectSecrets } = core;
  const headscaleService = new HeadscaleService(keys.data, settings.mesh, settings.dataDir);
  const machineTemporalAddress = settings.instance?.machineTemporalAddress;
  const gatewayTlsPlace = settings.instance?.gatewayTls;
  const gatewayTls = typeof machineTemporalAddress === 'string' && gatewayTlsPlace && !isOff(gatewayTlsPlace) ? machineGatewayTls(gatewayTlsPlace, settings.temporal.caPath) : undefined;
  const machineTemporal = typeof machineTemporalAddress === 'string' && gatewayTls ? { address: machineTemporalAddress, namespace: settings.temporal.namespace, ca: gatewayTls.ca, serverName: gatewayTls.serverName } : undefined;
  if (machineTemporalAddress && isOff(machineTemporalAddress)) console.warn(`[machines] ${machineTemporalAddress.off}`);
  const machineBundle = newMachineBundle(path.join(__dirname, '../../..'), settings.dataDir);
  const late: { instances?: Awaited<ReturnType<typeof wireInstances>>; removal?: ReturnType<typeof wireAccounts> } = {};
  const stopsNaming = stopsNamingWith(process.exit, (line) => console.error(line));
  const accountRemoval = () => {
    if (!late.removal) throw new Error('this server keeps no accounts, so it removes none');
    return late.removal;
  };
  const { accounts: machineAccounts, installs: koalaInstalls, machines: machineService, clusters: machineClusters, instanceArrived, instanceCaller } = machineSides({
    role, db, io, dataKey: keys.data, publicUrl: PUBLIC_URL, meshLoginServer: isOff(settings.mesh) ? undefined : settings.mesh.loginServer, registry: settings.root?.registry, koalaMachineId: settings.clusters.here.koalaMachineId, mesh: headscaleService,
    devices: { status: localAgentStatus, tell: tellDevice, ask: askDevice, drop: dropDevice },
    projects: projectRepoService, bundle: machineBundle, rootToken, clients: rootProvider,
    side: instanceSide, dependencies,
    instances: () => (late.instances ? { service: late.instances.instanceService, places: late.instances.instanceService, tellInstance: late.instances.tellInstance } : undefined),
  });
  const modelService = new ModelService(db, appService, clusterService, clusterProxyService, servedWindowsOverHttp(), keys.data, settings.endpointRules);

  const toolCallParsers = createToolCallParsers({
    db,
    dataKey: keys.data,
    huggingFaceUrl: settings.tests.huggingFaceUrl,
    dependencies,
    clusterAccess,
    probeClusterId: clusterService.ownClusterId(),
  });
  const temporalBridge = new TemporalBridge(db, path.join(settings.dataDir, 'logs'), io, keys.data, clusterService, { dependencies, toolCalling: toolCallParsers, memoryIndex: memoryIndexReachOf(memoryIndexOf(tenantServices, role.role), dependencies), rootUrl: role.instance?.rootUrl });
  if (tenants) {
    await temporalBridge.appJobs.endNeverStarted();
    temporalBridge.startAskedWhenAnswering(dependencies);
    await keepTrying('⚠️ Temporal is not connected yet, so work that needs it is refused until it is', async () => {
      await temporalBridge.start();
      await temporalBridge.startActiveWorkflowRecovery();
      await temporalBridge.startAsked();
    }, (message) => console.warn(message), (reason) => stopsNaming('Connecting to Temporal', reason));
  }

  const runTokens = new RunTokens({ store: db.engine, root: rootSignIn ?? { none: `${role.role} runs no runs of a person, so it holds no run tokens` }, dataKey: keys.data, log: (message) => console.warn(`[run-tokens] ${message}`), refusals: dependencies });
  if (tenants) void runTokens.endLeftovers().catch((err: Error) => console.warn(`[run-tokens] the tokens of runs that ended while this backend was down could not be read, so they are handed back at its next start: ${err.message}`));
  const engine = engineCore({ db, role, temporalBridge, machines: machineService, checks: () => level2Service, revocations, runTokens, models: modelService, posted: notifyConversationMessage(io) });
  const {
    extensions, agentDirectory, engineRegistry, engineRuns, workspaceBuilds, workspaceRepos, workspaceConclusions,
    memoryKeeper, concluded, runningRecords, bench, agentsHolder, workspaceDependencies,
  } = engine;
  temporalBridge.onModelServed = engine.modelsChanged;
  temporalBridge.onAppApplied = (id) => {
    void appExposureService.placeAgain(id).catch(ignore(PLACED_AT_NEXT_START));
  };
  temporalBridge.onRemoveAppModel = appModelRemover({ db, clusters: clusterService, koalaMachineId: settings.clusters.here.koalaMachineId, machines: machineService });
  const workFailures = workFailuresFor({ db, temporalBridge, metrics, records: runningRecords });
  notPlacedApps.keepIn(workFailures);

  const engineStream = startEngineStream({ role, push, io, db, connection: settings, core: engine, models: modelService, notices, postNotice, workFailures, machineClusters, storedFiles: instanceFiles?.activities, dependencies, ownerRemovalToRoot: instanceReporter, stopsNaming });
  if (instanceFiles) keepStoredFilesSwept({ workflows: async () => (await getTemporalClient()).workflow, engineTaskQueue, stopsNaming });
  if (instanceFiles && !settings.underTest) archiveOldFilesOnce({ db, storedFiles: instanceFiles.storedFiles, clusters: clusterService, refusals: dependencies });

  const security = new SecurityEvents({ db });
  const happenings = new SecurityHappenings({ db, events: security, owed: owedEventsIn(path.join(settings.dataDir, 'security-events-owed')), log: (line) => console.warn(line) });
  if (holdsAccounts(role)) await happenings.start();
  const securityMailer = new SecurityMailer({ store: db.accounts, mail, rootUrl: PUBLIC_URL, log: (line) => console.warn(line) });
  const securityMail = holdsAccounts(role) ? securityMailer.start() : undefined;
  const authService = new AuthService(db, { codeKey: keys.data, ...(holdsAccounts(role) ? { security, happenings } : { security: undefined, happenings: undefined }), mail, production, push, ...(isOff(settings.twilio) ? {} : { twilio: settings.twilio, fetch: reportingFetch(dependencies, 'twilio', dependencyFetch) }) });
  const passwords = new PasswordService({ db, codeKey: keys.data, auth: authService, breached: loadBreachedPasswords(), revocations, security, happenings });
  const sessionSockets = new SessionSockets();
  browserSessions.onEnd((sessionId) => sessionSockets.end({ kind: 'session', sessionId }));
  socketsFollowRenewals(browserSessions, sessionSockets);
  socketsEndAfterSessions(revocations, browserSessions, sessionSockets);
  app.set('trust proxy', settings.trustProxy);
  app.use(inFlightLimit());
  app.use(cors({
    origin: (origin, callback) => callback(null, originAllowed(origin)),
    credentials: true,
  }));

  refuseWebhookOfDeletingProjects(tenant, db);
  tenant.post('/webhooks/gitea/:projectId', express.raw({ type: 'application/json' }), asyncRoute(async (req, res) => {
    try {
      const projects = await db.projects.getProjects();
      const project = projects.find((p) => p.id === req.params.projectId);
      if (!project) return res.status(404).json({ error: 'Unknown project' });
      if (!project.webhookSecretEnc) return res.status(500).json({ error: 'Project has no webhook secret configured' });

      const secret = decryptValue(project.webhookSecretEnc, keys.data);
      const rawBody = req.body as Buffer;
      if (!giteaService.verifyWebhookSignature(rawBody, req.header('X-Gitea-Signature'), secret)) {
        return res.status(401).json({ error: 'Invalid webhook signature' });
      }

      const decided = pushToBuild(JSON.parse(rawBody.toString('utf8')));
      if ('ignored' in decided) return res.status(200).json({ status: 'ignored', reason: decided.ignored });
      const payload = decided.build;

      workspaceBuilds.pushed(project, payload.after, payload.commits).catch((err: Error) =>
        console.error(`[webhook] Failed to start the workspace build for project ${project.id}: ${err.message}`)
      );
      const build = await temporalBridge.runPipeline(project, payload.after, payload.ref);
      if ('failed' in build && build.failed) return res.status(502).json({ error: build.failed });
      res.status(202).json({ status: 'accepted', ...('waiting' in build && build.waiting ? { waiting: build.waiting } : {}) });
    } catch (err) {
      console.error(`[webhook] Gitea webhook error: ${(err as Error).message}`);
      res.status(500).json({ error: 'Internal error processing webhook' });
    }
  }));

  app.use(metrics.middleware());
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, hsts: production }));
  app.use(TEMPORAL_JWKS_PATH, temporalKeysRouter({ temporalKey: keys.temporal }));
  const csp = cspHeader(settings.csp);
  if (csp) app.use((_req, res, next) => { res.setHeader(csp.name, csp.value); next(); });
  app.post(CSP_REPORT_PATH, rateLimit({ windowMs: CSP_REPORT_LIMIT.windowMs, limit: CSP_REPORT_LIMIT.max, standardHeaders: 'draft-8', legacyHeaders: false, message: '' }), express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '64kb' }), (req, res) => {
    const line = violationLine(req.body);
    if (line) console.warn(`[csp] ${line}`);
    res.status(204).end();
  });
  const limited = RATE_LIMITS.map((rule) => rateLimit({
    windowMs: rule.windowMs,
    limit: rule.max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: rule.said },
    skipSuccessfulRequests: rule.countsOnlyFailures,
    requestWasSuccessful: (_req, res) => !countedAgainst(rule, res.statusCode),
    skip: (req) => req.path === '/edge/auth' || ruleFor(req.path)?.name !== rule.name,
  }));
  app.use('/api', ...limited);
  app.use(OIDC_PATH, ...limited);
  const sameSiteOnly: express.RequestHandler = (req, res, next) => {
    if (req.path === '/edge/auth') return next();
    const refused = crossSiteRefusal(req.method, { host: req.headers.host, origin: req.headers.origin, fetchSite: req.get('sec-fetch-site') }, ours);
    if (refused) return res.status(403).json({ error: `Refused: ${refused}` });
    next();
  };
  app.use('/api', sameSiteOnly);
  app.use(INTERACTION_PATH, sameSiteOnly);
  const credentialService = new CredentialService(db, keys.data, { claims: claimSettings, credentials: settings.operator });
  credentialService.reportTo(dependencies);
  const vpsCatalogService = new VpsCatalogService(vpsCatalogAdapters(() => ovhSubsidiaryOf(settings.operator.ovhSubsidiary)));

  const setup = settings.root ? firstAdminSetup({ setupCode: settings.root.setupCode, production }, (await db.accounts.getUsers()).length === 0) : undefined;
  if (setup?.say) console.log(`🔑 ${setup.say}`);
  const auth = createAuth({ db, publicUrl: PUBLIC_URL, role: role.role, open: openRoutesOf(role.role), instanceOwnerId: claimSettings.instanceOwnerId, setupCode: setup?.code, throughRoot: { sessions: browserSessions, signIn: rootSignIn }, ...(signsInThroughRoot(role.role) ? {} : { revocations, peopleChanged: (change: PeopleChange) => late.instances?.peopleChanged?.(change) }), bearer: signsInThroughRoot(role.role) ? runBearersFor(rootSignIn, db, claimSettings) : undefined });
  const devices = devicesFor({ auth, store: db.accounts, authService, place: { holdsAccounts: holdsAccounts(role) }, ...(holdsAccounts(role) ? { revocations } : {}) });
  const signInsSeen = signInsSeenFor({ auth, store: db.accounts, security });
  const { requireOperator } = auth;

  app.use('/api', auth.requireAuth);
  if (role.instance) app.use('/api', projectsOnly(COLLABORATOR_REACHES, role.instance.ownerId));
  const jsonParsers = { signedIn: express.json({ limit: JSON_LIMITS.signedIn }), signedOut: express.json({ limit: JSON_LIMITS.signedOut }) };
  app.use((req, res, next) => jsonParsers[jsonLimitFor(req.path, Boolean((req as { user?: unknown }).user))](req, res, next));
  refuseWorkOfDeletingProjects(tenant, db);
  if (role.role === 'root') {
    const offNeeds = isOff(settings.clusters.rootKubeconfig) ? { cluster: settings.clusters.rootKubeconfig.off } : {};
    app.use('/api/ready', readinessRouter({ readiness: () => dependencies.readiness(offNeeds), askedBy: (req) => auth.askerOf(req, 'administer'), metrics }));
  }
  app.get('/api/metrics', asyncRoute(async (req, res) => {
    if (!metrics.allowed(req.headers.authorization)) return res.status(401).json({ error: 'metrics are read with the METRICS_TOKEN' });
    res.type(metrics.contentType).send(await metrics.text());
  }));

  const presence = wirePresence({ db, io });
  const signedInSockets = wireSockets({ io, db, role, presence, payloadBlobs: sharedPayloadBlobs(), sessionSockets, payloadKey: keys.payload, dataKey: keys.data, auth, machines: machineService, machineTokens: signsInThroughRoot(role.role) ? rootSignIn : undefined, machineClusters, clusters: clusterService, apps: appService, telemetry: machineTelemetry({ sink: () => telemetrySink }), machineTemporal, runs: { life: runLifeVia(() => getTemporalClient(), dependencies), closed: runClosedVia(() => getTemporalClient(), dependencies) } });
  socketsHearDependencies(io, dependencies);

  const signInWith = settings.root ? settings.root.signIn : { providers: [], problems: [] };
  const signInReturn = settings.root ? settings.root.signInReturn : {};
  for (const problem of [...signInWith.problems, ...(signInReturn.problem ? [signInReturn.problem] : [])]) console.warn(`[sign-in] ${problem}`);
  const signInProviders = new SignInProviders({ providers: signInWith.providers, publicUrl: PUBLIC_URL, returnUrl: signInReturn.url, accounts: authService });
  app.use('/api/auth', authRouter({
    db, authService, auth, devices, codeKey: keys.data, appUrl: APP_URL, start: START_PATH, interactionPath: INTERACTION_PATH, accounts: holdsAccounts(role), instanceOwnerId: claimSettings.instanceOwnerId, revocations, security,
    providers: signInProviders, passwords, apiClients: new OwnerApiClients(db.instances),
  }));
  const interactions = rootProvider ? interactionRouter({ db, authService, auth, devices, codeKey: keys.data, appUrl: APP_URL, interactions: rootProvider, providers: signInProviders }) : undefined;
  if (holdsAccounts(role)) app.use('/api/auth/password', passwordRouter({ passwords, devices }));
  tenant.get('/ingress/verify', asyncRoute(async (req, res) => {
    const domain = String(req.query.domain ?? '');
    if (!domain) return res.status(400).send('domain required');
    const deployments = await db.infrastructure.getDeployments();
    const owned = deployments.some((d) => d.isExposedPublicly && d.publicHostname === domain);
    return owned ? res.status(200).send('ok') : res.status(404).send('unknown host');
  }));

  const instancesWiring = await wireInstances({
    role, settings, app, tenant, db, mail, identity, auth, sessionKey: keys.session, publicUrl: PUBLIC_URL,
    repoRoot: path.join(__dirname, '../../..'), dataDir: settings.dataDir, access: clusterService.access,
    side: instanceSide, syncExposedApps: () => appExposureService.syncExposedApps(), provider: rootProvider, interactions, signIn: rootSignIn, browserSessions, rootToken, io,
    confirmations: authService,
    instanceArrived, installs: koalaInstalls, stopsNaming,
    ownerRemoval: { removing: (ownerId) => accountRemoval().ownerRemoving(ownerId), told: (ownerId, progress) => accountRemoval().koalaTold(ownerId, progress) },
  });
  const appSignInOfInstance = role.instance && rootToken
    ? instanceAppSignIn({ rootUrl: role.instance.rootUrl, instanceId: role.instance.id, token: rootToken, db, dataKey: keys.data, dependency: dependencies, io })
    : undefined;
  appOAuthClients = appSignInOfInstance?.clients;
  appSignIn = appSignInOfInstance?.signIn;
  const reachesApps = appReach({ exec: execInAppPods(clusterService.access), apiAt: appServiceHttp(clusterProxyService, dependencyFetch) });
  const edgeAuth = signsInThroughRoot(role.role)
    ? new EdgeAuthService({
      db,
      sessionSecret: keys.session,
      dataKey: keys.data,
      publicUrl: PUBLIC_URL,
      claims: claimSettings,
      appTokens: rootSignIn,
      handOver: handsOver(appSignInOfInstance?.signIn, reachesApps),
      endLive: instanceSide.edge?.endLive,
    })
    : undefined;
  if (edgeAuth) {
    revocations.listen((event) => edgeAuth.recordUserRevocation(event));
    app.use('/api/edge', edgeAuthRouter({ edgeAuth, auth, sessions: browserSessions }));
  }
  const appAccounts = appSignInOfInstance
    ? await appAccountsKept({ signIn: appSignInOfInstance.signIn, db, revocations, sessions: browserSessions, reach: reachesApps })
    : undefined;
  late.instances = instancesWiring;
  const people = async () => (await db.accounts.getUsers()).filter((user) => !user.space).map((user) => auth.principalFor(user));
  const { monitoring } = wireMonitoring({ machineStatus: localAgentStatus, tenant, app, operatorOnly: requireOperator('administer'), db, role, io, clusters: clusterService, proxy: clusterProxyService, notices, notifications, push, mail, people });
  const workerService = new WorkerService();
  wireInfrastructure({
    tenant, operatorOnly: requireOperator('administer'), confirmed: devices.confirmed, reporter: dependencies, db, dataKey: keys.data, sessionKey: keys.session, publicUrl: PUBLIC_URL, appUrl: APP_URL, openRouterUrl: settings.tests.openRouterUrl, endpointRules: settings.endpointRules, googleDrive: settings.operator.googleDrive, repoRoot: path.join(__dirname, '../../..'),
    credentials: credentialService, clusters: clusterService, apps: appService, proxy: clusterProxyService,
    temporalBridge, toolCalling: toolCallParsers, gitea: giteaService, infisical: infisicalService, exposure: appExposureService,
    vpsCatalog: vpsCatalogService, worker: workerService, registry: registryService, appOAuthClients,
    modelsChanged: engine.modelsChanged,
  });

  const projectReach = projectReachIn(db.projects);

  const files = instanceFiles ? wireFiles({ tenant, db, files: instanceFiles, projectRepos: projectRepoService, gitea: giteaService, projectReach, revocations, ownerId: koalaOwner }) : undefined;
  const releases = wireReleases({
    tenant, db, database: { mongo: settings.mongo, dataKey: keys.data }, io, gitea: giteaService, infisical: infisicalService, clusters: clusterService, projectRepos: projectRepoService, temporalBridge, dependencies,
    runs: engineRuns, notices, postNotice, secrets: projectSecrets, agents: agentDirectory, registry: engineRegistry,
    exposure: appExposureService, channels, projectReach,
  });
  const { odooReleases, releaseSettings, customizations } = releases;
  signInFollowing.followWith({ deployments: db.infrastructure, signIn: appSignIn, releases: odooReleases, configs: temporalBridge });
  wireMachines({
    app, tenant, servesTenants: tenants, accounts: machineAccounts, installs: koalaInstalls,
    machineTokens: signsInThroughRoot(role.role) ? rootSignIn : undefined, ownerId: role.instance?.ownerId,
    instanceCaller,
    db, dataKey: keys.data, publicUrl: PUBLIC_URL, repoRoot: path.join(__dirname, '../../..'), machines: machineService, bundle: machineBundle, projectRepos: projectRepoService,
    ...(tenants ? {
      metricsWrite: async (body: Buffer) => {
        const own = clusterService.ownClusterId();
        if (!own) return { status: 503, text: 'this Koala runs in no cluster of its own to keep metrics on' };
        const base = await clusterProxyService.serviceUrl(own, 'prometheus');
        const answer = await fetch(new URL('api/v1/write', base.endsWith('/') ? base : `${base}/`), {
          method: 'POST', body, headers: { 'content-type': 'application/x-protobuf', 'content-encoding': 'snappy', 'x-prometheus-remote-write-version': '0.1.0' },
        });
        return { status: answer.status, text: await answer.text() };
      },
      gateway: gatewayTls && {
        port: settings.instance!.gatewayPort,
        host: settings.listenHost,
        upstream: settings.temporal.address,
        namespace: settings.temporal.namespace,
        temporalKey: keys.temporal,
        temporalCa: temporalTls(settings.temporal).serverRootCACertificate,
        tls: gatewayTls,
        payloadBlobs: sharedPayloadBlobs(),
      },
    } : {}),
  });
  late.removal = wireAccounts({ app, role, db, temporal: getTemporalClient, currentRelease: settings.root?.imageTag, operatorOnly: requireOperator('manage-accounts'), clearSession: auth.clearSession, devices, revocations, security, happenings, mailer: securityMailer, sessionKey: keys.session, tellInstance: (instanceId, event) => late.instances?.tellInstance?.(instanceId, event) });
  tenant.use('/api/models', modelsRouter({ modelService, db, credentialService, machines: machineService, rateLimits: getModelRateLimiterSnapshot }));
  tenant.use('/api/tool-call-parsers', toolCallParsersRouter({ parsers: toolCallParsers }));

  const { poisoning, evalHost, level2Service, mcpCatalogue, documentService } = await wireEngine({
    tenant, db, io, port, registry: tenantServices ? tenantServices.registry : { none: `${role.role} builds no workspace images, so it pushes to no registry` }, webTools: { settings: tenantServices?.webTools ?? {}, dependencies }, dependencies, memoryIndex: memoryIndexReachOf(memoryIndexOf(tenantServices, role.role), dependencies), role, dataKey: keys.data, core: engine, temporalBridge, models: modelService, gitea: giteaService, koalasCluster: onKoalasCluster(clusterAccess, koalasCluster), access: clusterAccess,
    ...(instanceFiles ? { files: instanceFiles.fileService, artifacts: instanceFiles.artifacts } : {}), projectRepos: projectRepoService, customizations, releaseSettings, treeModels: () => treeModels, operatorOnly: requireOperator('administer'), push, mail,
  });
  if (evalHost.storyDrops && files) files.setStoryDrops(storyDropsFor({ db, projectRepos: projectRepoService, gitea: giteaService, work: evalHost.storyDrops }));
  if (tenants) void odooReleases.start().then(() => db.accounts.getUsers()).then((users) => odooReleases.recover(users.map((user) => user.id))).catch((err: Error) => console.warn(`[releases] the releases that were running when the backend stopped could not be followed again: ${err.message}`));
  if (tenants) setUp.whenUp('gitea', 'giving release namespaces their registry login', () => { void releases.letReleasesPull().catch((err: Error) => console.warn(`[releases] could not give release namespaces their registry login: ${err.message}`)); });

  const payloadStorage = new PayloadStorageService(sharedPayloadBlobs(), () => getTemporalClient());
  const sweepPayloads = async (): Promise<void> => {
    try {
      const report = await payloadStorage.sweep();
      if (report.released.length > 0 || report.orphans > 0) {
        console.log(`[payloads] released the stored payloads of ${report.released.length} finished workflows and ${report.orphans} unowned ones; ${report.kept} still in Temporal`);
      }
    } catch (err) {
      console.warn(`[payloads] could not sweep stored Temporal payloads: ${(err as Error).message}`);
    }
  };

  if (tenants) {
    setTimeout(() => { void sweepPayloads(); }, PRUNE_FIRST_DELAY_MS).unref();
    setInterval(() => { void sweepPayloads(); }, PRUNE_INTERVAL_MS).unref();
  }

  const { treeModels, groveRuns, talk, designs } = wireProjects({
    designFiles: instanceFiles?.storedFiles ?? { none: `${role.role} keeps no person's files` }, documents: documentService,
    tenant, db, io, role, dataKey: keys.data, core, gitea: giteaService, refusals: dependencies, setUp, infra: infraService, clusters: clusterService, apps: appService,
    temporalBridge, models: modelService, registry: engineRegistry, runs: engineRuns, runCopies: engine.runCopies, extensions, evalHost,
    workspaceBuilds, workspaceConclusions, workspaceRepos, concluded, projectReach, rootToken, presence,
    held: peopleRenewed ? heldOnProjectThrough(peopleRenewed, engine.runGrants) : undefined,
  });
  const { egress } = await wireActions({
    tenant, db, role, egressKey: keys.egress, temporalBridge, monitoring, releaseSettings,
    treeModels, mcpCatalogue, workspaceDependencies, agentDirectory, agentsHolder, concluded, access: clusterAccess, infisical: infisicalService, clusters: clusterService,
  });
  const { infrastructure: attention } = wireRunning({
    tenant, db, temporalBridge, monitoring, workFailures, records: runningRecords, checks: level2Service, trees: groveRuns, runs: engineRuns,
    bench, keeper: memoryKeeper, access: clusterAccess, koala: koalaPlace(settings.clusters.here, isOff(settings.terraform) ? undefined : settings.terraform),
    dependencies: { own: () => dependencies.down(), workers: () => db.platform.dependencyStates() },
    signals: { open: (ownerId) => poisoning.list(ownerId, { open: true }) },
    egress,
    appLogouts: appSignInOfInstance?.clients,
  });
  wireHome({ tenant, db, io, attention, talk, designs });
  let provisioning: { close(): Promise<void> } | undefined;
  if (role.role === 'instance' && role.instance && settings.instance) {
    if (!instanceReporter) throw new Error('this instance has its client settings but no sign-in through root to get a service token with');
    const clusterId = koalaClusterId;
    const instanceNamespace = settings.instance.namespace;
    wireOwnerRemoval(instanceSide, new OwnerRemoval({ ownerId: role.instance.ownerId, root: instanceReporter, workflows: temporalRemovalWorkflows(getTemporalClient, QUEUES.engine) }));
    const wired = wireProvisioning({
      tenant, db, io, runs: engineRuns, dependencies,
      temporal: temporalBridge,
      root: instanceReporter,
      koala: clusterId
        ? { ownerId: role.instance.ownerId, clusterId, revision: settings.instance.revision }
        : { off: NO_CLUSTER_OF_ITS_OWN },
      cpu: setupCpuFor({ access: clusterAccess, namespace: instanceNamespace, deployments: db.infrastructure, freeCpu: freeCpuThrough(clusterProxyService) }),
      ready: koalaRolloutWaitFor({ access: clusterAccess, namespace: instanceNamespace }),
    });
    if (!isOff(wired)) {
      provisioning = wired;
      wireSetupAgain(instanceSide, wired);
    }
    setUp.whenUp('egress', 'keeping the egress proxy in step with the grants', () => { void egress.keepSynced(); });
    setUp.whenUp('egress', 'following what the egress proxy refuses', () => { void new EgressRefusals({ kube: clusterAccess, note: (refusals) => poisoning.refused(refusals) }).follow(); });
  }
  if (!settings.underTest && gitea && tenants) {
    setUp.whenUp('gitea', 'moving the projects\' build webhooks to reach this Koala', () => {
      runOnce(db.platform, 'project-webhooks-reach-koala', new Date().toISOString(), () => projectRepoService.repointWebhooks()).then(
        (result) => { if (result.repointed) console.log(`[webhooks] ${result.repointed} projects' build webhooks now reach ${gitea.reachesKoalaAt}`); },
        (err: Error) => console.warn(`[webhooks] the projects' build webhooks are moved at the next start: ${err.message}`),
      );
    });
  }

  if (!settings.underTest && tenants) {
    setUp.whenUp('gitea', 'cleaning up the old build tokens', () => { void runOnce(db.platform, BUILD_TOKENS_MIGRATION, new Date().toISOString(), () => cleanUpBuildTokens({
      deployments: () => db.infrastructure.getDeployments(),
      writePullSecret: pullSecretWriter(clusterAccess, { host: () => giteaService.getRegistryHost(), login: () => giteaService.registryLogin() }),
      runningBuilds: async () => {
        const jobs = JSON.parse(await clusterAccess.kubectl(koalasCluster(), ['get', 'jobs', '-n', 'pipeline-builds', '-o', 'json'])) as { items?: { status?: { active?: number } }[] };
        return (jobs.items ?? []).filter((job) => (job.status?.active ?? 0) > 0).length;
      },
      buildTokens: () => giteaService.buildTokenNames(),
      revoke: (name) => giteaService.revokeToken(name),
    })).then(
      (result) => { if (Object.keys(result).length) console.log(`[tokens] old build tokens: ${Object.entries(result).map(([key, n]) => `${key}=${n}`).join(' ')}`); },
      (err: Error) => console.warn(`[tokens] the old build tokens wait for the next start: ${err.message}`),
    ); });
    appExposureService.syncExposedApps().catch((e) => {
      const err = e instanceof Error ? e.message : String(e);
      console.error(`[edge] ${err}`);
    });
  }

  if (production) {
    const distPath = path.resolve(__dirname, '../../frontend/dist');
    if (fsSync.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(distPath, 'index.html')));
      console.log(`📦 Serving the frontend from ${distPath}`);
    } else {
      console.warn(`⚠️  NODE_ENV=production but no frontend build at ${distPath} — run \`npm run build\`.`);
    }
  }

  app.use(errorResponder);

  await new Promise<void>((listening, refused) => {
    httpServer.once('error', (err: NodeJS.ErrnoException) => {
      refused(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use by another process. Stop what holds it, or run npm run dev:reset.`) : err);
    });
    httpServer.listen(port, () => listening());
  });
  console.log(`🚀 Provisioning Server Active on ${servedAt()}`);

  void dependencies.start();

  const place = settings.pod;
  const account = settings.clusters.serviceAccount;
  let stopping = false;
  const shutdown = (failed = 0) => {
    if (stopping) return;
    stopping = true;
    void stopBackend({
      stopping: () => { dependencies.stop(); clusterProxyService.stopAll(); void provisioning?.close(); void securityMail?.close(); happenings.close(); void appAccounts?.stop(); },
      sockets: signedInSockets,
      streams: engineStream,
      drain: { place, ...(account ? { slices: inClusterSlices(account) } : {}), server: httpServer, log: (line) => console.log(line) },
      exit: (code) => process.exit(Math.max(code, failed)),
    });
  };

  process.on('SIGINT', () => shutdown());
  process.on('SIGTERM', () => shutdown());

  return { app, io, temporalBridge, db, settings };
}

if (startsHere) {
  Runtime.install({ shutdownSignals: [] });
  bootstrap().catch((err) => {
    if (err instanceof SettingsError) console.error(`[bootstrap] ${err.message}`);
    else console.error('[bootstrap] the backend could not start, so it stops rather than staying up without serving:', err);
    process.exit(1);
  });
}
