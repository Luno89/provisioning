import path from 'path';
import fs from 'fs/promises';
import type { Server as SocketServer } from 'socket.io';
import {
  type Database, type SecretKey, holdsAccounts, servesTenants, signsInThroughRoot, type RoleConfig,
  getTemporalClient, type MailService, type createAuth, claimSettingsFrom, operatorsAmong, keepPlatformWorkflowRunning,
  MailReputation, isOff, type BackendSettings, type Off, type DependencyStates,
} from '../../platform/index.js';
import type { InstanceRecord } from '../lib/instances.js';
import type { BrowserSessions, Mounts, PersonThroughRoot, StopsNaming, Watching } from '../../platform/index.js';
import type { IdentityService } from '../services/IdentityService.js';
import type { RunGrantService } from '../../engine/index.js';
import type { HeldOnProject } from '../../projects/index.js';
import { InstanceService, type SetupInstalls } from '../services/InstanceService.js';
import { InstanceReach } from '../services/InstanceReach.js';
import { InstanceRoutes, socketCaddy } from '../services/InstanceRoutes.js';
import { InstanceAddresses, adminEdge } from '../services/InstanceAddresses.js';
import { InstanceUpdates } from '../services/InstanceUpdates.js';
import { InstanceChart, releaseInventory } from '../services/InstanceChart.js';
import { chartDataVersion, ReleaseCatalogue } from '../services/ReleaseCatalogue.js';
import { DependencyWatch } from '../services/DependencyWatch.js';
import { DEPENDENCY_WATCH_ID } from '../lib/dependency-findings.js';
import { WithdrawalNotices } from '../services/WithdrawalNotices.js';
import { InstanceMailLimit } from '../services/InstanceMailLimit.js';
import { InstancePresence, type InstancePresenceDeps } from '../services/InstancePresence.js';
import { InstanceWatchSetting } from '../services/InstanceWatchSetting.js';
import { RootPresence } from '../services/RootPresence.js';
import { instanceWatchRouter } from '../routes/instance-watch.js';
import { hearAlso, peopleNamed, PRESENCE_NAMESPACE, PRESENCE_RENEW, PRESENCE_TOKEN, presenceAuth, PROJECT_PEOPLE_CHANGED, type Heard } from '../lib/instance-watch.js';

export type TellInstance = (instanceId: string, event: string, said?: unknown) => void;

export function heldOnProjectThrough(renewed: Heard, grants: Pick<RunGrantService, 'revokeGrantsOf'>): HeldOnProject {
  return {
    narrowed: async (projectId, people) => {
      for (const personId of people) await grants.revokeGrantsOf({ personId, because: 'role-narrowed', projectId });
    },
    changed: (people) => { renewed({ people }); },
  };
}

export function hearPeopleChanged(side: Pick<InstanceSide, 'hear'>, io: SocketLike, ownerId: string, renewed: Heard): void {
  side.hear(PROJECT_PEOPLE_CHANGED, () => notifyPeopleChanged(io)(ownerId));
  side.hear(PROJECT_PEOPLE_CHANGED, renewed);
}

export function renewedWhenRootSays(sessions: Pick<BrowserSessions, 'renewOf'>, root: Pick<PersonThroughRoot, 'renew'>, dependency: Pick<DependencyStates, 'refused' | 'failed' | 'whenAnswering'>): Heard {
  const owed = new Set<string>();
  const renew = (person: string): void => {
    owed.delete(person);
    sessions.renewOf(person, root).then(({ kept }) => { if (kept.length) owed.add(person); }, (err: unknown) => {
      owed.add(person);
      if (dependency.failed('mongo', err) === err) throw err;
    });
  };
  const renewOwed = (): void => { for (const person of [...owed]) renew(person); };
  dependency.whenAnswering('root', renewOwed);
  dependency.whenAnswering('mongo', renewOwed);
  return (said) => {
    const people = peopleNamed(said);
    if (!people) {
      dependency.refused('root', `it said whose access here changed in a form this Koala cannot read (${JSON.stringify(said)}), so each of them keeps the access they had until their next renewal`);
      return;
    }
    for (const person of people) renew(person);
  };
}
import type { EdgeSettings } from '../lib/edge-settings.js';
import type { ClusterAccess, InstanceEdge } from '../../infrastructure/index.js';
import { identityRouter } from '../routes/identity.js';
import { rootClientRouter, signInRouter, type RootClientRouterDeps } from '../routes/sign-in.js';
import type { Router } from 'express';
import { oidcProviderRouter } from '../routes/oidc-provider.js';
import type { RootProvider } from '../services/RootProvider.js';
import type { RootSignIn } from '../services/RootSignIn.js';
import { OIDC_PATH } from '../lib/oidc.js';
import { instancesRouter, type OwnerRemovalAtRoot } from '../routes/instances.js';
import { instanceAddressesRouter } from '../routes/instance-addresses.js';
import { instanceUpdatesRouter } from '../routes/instance-updates.js';
import type { Routes } from '../../machines/index.js';
import { DependencyWatchWorkflow } from '../../workflows/DependencyWatchWorkflow.js';
import { QUEUES } from '../../platform/index.js';
import { notifyPeopleChanged, peopleChangedAtRoot, userRoom, type SocketLike } from '../../engine-host/temporal/stream-worker.js';
import { KOALA_INSTALL_CHANGED } from '@koala/engine-core/koala-install';
import type { PeopleChange } from '../../platform/index.js';
import { peopleRouter, People, SecurityEvents } from '../../accounts/index.js';


export function edgeOf(edge: EdgeSettings | Off, addresses: () => InstanceAddresses | undefined): InstanceEdge | undefined {
  return isOff(edge) ? undefined : adminEdge(edge, addresses);
}

const selfUpgradeOf = (settings: BackendSettings): { cronJob?: string; namespace?: string } => {
  const upgrade = settings.instance?.selfUpgrade;
  return upgrade && !isOff(upgrade) ? upgrade : {};
};

export interface InstanceSidePlace {
  edge: EdgeSettings | Off;
  unreachableAfterMs: number;
}

export class InstanceSide {
  readonly edge: InstanceEdge | undefined;
  private addresses: InstanceAddresses | undefined;
  private rootPresence: RootPresence | undefined;
  private readonly heard: Record<string, Heard> = {};

  constructor(private readonly role: RoleConfig, private readonly place: InstanceSidePlace, private readonly rootToken: (() => Promise<string>) | undefined) {
    this.edge = role.instance ? edgeOf(place.edge, () => this.addresses) : undefined;
  }

  follow(republish: () => Promise<void>): void {
    if (!this.edge?.name || !this.role.instance || !this.rootToken) return;
    this.addresses = new InstanceAddresses(
      { rootUrl: this.role.instance.rootUrl, instanceId: this.role.instance.id, token: this.rootToken, name: this.edge.name },
      republish,
    );
    this.addresses.refresh().catch((err: Error) => console.warn(`[addresses] ${err.message}`));
  }

  current(): InstanceAddresses | undefined {
    return this.addresses;
  }

  hear(event: string, handler: Heard): void {
    hearAlso(this.heard, event, handler);
  }

  watchRoot(tell: (ownerId: string, message: { title: string; body: string; path: string; tag: string }) => Promise<unknown>, dependencies: DependencyStates): void {
    if (!this.role.instance || !this.rootToken || this.rootPresence) return;
    const presence = new RootPresence({
      rootUrl: this.role.instance.rootUrl,
      instanceId: this.role.instance.id,
      ownerId: this.role.instance.ownerId,
      token: this.rootToken,
      tell,
      afterMs: this.place.unreachableAfterMs,
      heard: this.heard,
      dependency: dependencies,
    });
    this.rootPresence = presence;
    dependencies.toldByConnection('root');
    presence.start();
  }
}

export interface InstancesWiringDeps {
  stopsNaming: StopsNaming;
  role: RoleConfig;
  settings: BackendSettings;
  app: Routes;
  tenant: Mounts;
  db: Database;
  mail: MailService;
  identity: IdentityService;
  auth: Pick<ReturnType<typeof createAuth>, 'requireOperator' | 'principalFor' | 'userOf' | 'sessionHandle' | 'sessionOf' | 'endSession' | 'clearSession'>;
  confirmations: NonNullable<RootClientRouterDeps['confirmations']>;
  sessionKey: SecretKey;
  publicUrl: string;
  repoRoot: string;
  dataDir: string;
  access: Pick<ClusterAccess, 'kubectl' | 'apply' | 'kubeconfigOf' | 'own' | 'packageChart'>;
  side: InstanceSide;
  syncExposedApps: () => Promise<void>;
  provider?: RootProvider | undefined;
  interactions?: Router | undefined;
  signIn?: RootSignIn | undefined;
  browserSessions?: BrowserSessions | undefined;
  rootToken?: (() => Promise<string>) | undefined;
  io: SocketServer;
  instanceArrived?: ((instance: InstanceRecord) => void) | undefined;
  installs?: SetupInstalls | undefined;
  ownerRemoval: OwnerRemovalAtRoot;
}

export interface InstancesWiring {
  instanceService: InstanceService | undefined;
  tellInstance?: TellInstance | undefined;
  peopleChanged?: ((change: PeopleChange) => void) | undefined;
}

export const presenceAtRoot = (io: SocketLike, store: InstancePresenceDeps['store'], mail: { toOwner: InstancePresenceDeps['tellOwner'] }, afterMs: number): InstancePresence =>
  new InstancePresence({
    store,
    tellOwner: (ownerId, message) => mail.toOwner(ownerId, message),
    reachChanged: (instance) => { io.to(userRoom(instance.ownerId)).emit(KOALA_INSTALL_CHANGED, {}); },
    afterMs,
  });

export async function wireInstances(deps: InstancesWiringDeps): Promise<InstancesWiring> {
  const { role, settings, app, tenant, db, identity, publicUrl } = deps;
  deps.side.follow(deps.syncExposedApps);

  app.use('/api/identity', identityRouter({
    servesTenants: servesTenants(role),
    accounts: holdsAccounts(role) ? {
      identity,
      signedIn: (req) => deps.auth.userOf(req),
      reachOf: async (instanceId) => (await db.instances.getWatch(instanceId))?.reach,
    } : undefined,
  }));
  if (deps.provider) {
    const provider = deps.provider;
    if (!deps.interactions || !deps.signIn || !deps.browserSessions) throw new Error('root\'s provider is mounted with the forms that sign people in and root\'s own web app as its client');
    app.use(OIDC_PATH, oidcProviderRouter({ provider, auth: deps.auth, interactions: deps.interactions }));
    app.use('/api/auth', rootClientRouter({ signIn: deps.signIn, sessions: deps.browserSessions, publicUrl }));
    provider.keepDelivering();
  }
  if (signsInThroughRoot(role.role) && deps.signIn && deps.browserSessions) {
    app.use('/api/auth', signInRouter({ signIn: deps.signIn, sessions: deps.browserSessions, identity, publicUrl, confirmations: deps.confirmations }));
  }

  tenant.use('/api/instance-addresses', instanceAddressesRouter({ addresses: () => deps.side.current() }));
  tenant.use('/api/instance-watch', instanceWatchRouter({
    setting: role.instance && deps.rootToken
      ? new InstanceWatchSetting({ rootUrl: role.instance.rootUrl, instanceId: role.instance.id, token: deps.rootToken })
      : undefined,
  }));

  tenant.use('/api/instance-updates', instanceUpdatesRouter({
    updates: role.instance && deps.rootToken
      ? new InstanceUpdates(
        { rootUrl: role.instance.rootUrl, instanceId: role.instance.id, token: deps.rootToken, ...selfUpgradeOf(settings) },
        (args) => deps.access.kubectl(deps.access.own(), args),
      )
      : undefined,
  }));

  if (!holdsAccounts(role) || !settings.root) return { instanceService: undefined };
  const root = settings.root;

  const instanceChart = new InstanceChart(deps.repoRoot, deps.access);
  const releaseCatalogue = new ReleaseCatalogue(db.instances, {
    repoRoot: deps.repoRoot,
    chartsDir: path.join(deps.dataDir, 'instance-charts'),
    imageTag: root.imageTag,
    imageDigest: root.imageDigest,
    chart: instanceChart.path,
    dataVersion: chartDataVersion(deps.repoRoot),
    inventory: (release, out) => releaseInventory(deps.repoRoot, release, out),
  });
  const withdrawalNotices = new WithdrawalNotices(db.instances, deps.mail, root.imageTag);
  releaseCatalogue.recordCurrent()
    .then(() => withdrawalNotices.tell())
    .catch((err: Error) => console.error(`[releases] could not record the release root runs: ${err.message}`));
  const routing = isOff(root.routing) ? undefined : root.routing;
  const routingDomain = routing?.domain;
  const reach = new InstanceReach(settings.reach);
  const instanceRoutes = routing
    ? new InstanceRoutes(db.instances, routing.domain, path.join(deps.dataDir, 'caddy'), socketCaddy(routing.caddy.adminSocket, routing.caddy.config, routing.caddy.log, routing.caddy.tlsAddress), reach, (message) => console.error(message))
    : undefined;
  const siteNames = routing
    ? routing.siteDomains.filter((site) => site.endsWith(`.${routing.domain}`)).map((site) => site.slice(0, -(routing.domain.length + 1)))
    : [];
  const dependencyWatch = new DependencyWatch({
    store: db.instances,
    inventoryOf: async (tag) => {
      const file = releaseCatalogue.inventoryFile(tag);
      if (!file) return undefined;
      try {
        return JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
      } catch {
        return undefined;
      }
    },
    currentRelease: root.imageTag,
    fetchImpl: fetch,
    sources: settings.tests.dependencySources,
    tell: async (message) => {
      for (const operator of operatorsAmong(await db.accounts.getUsers(), claimSettingsFrom(role))) {
        await deps.mail.toOwner(operator.id, message).catch((error: Error) => console.warn(`[dependencies] could not email ${operator.id} "${message.subject}": ${error.message}`));
      }
    },
    rootUrl: publicUrl,
  });
  keepPlatformWorkflowRunning({
    start: async (options) => (await getTemporalClient()).workflow.start(DependencyWatchWorkflow, options),
    workflowId: DEPENDENCY_WATCH_ID,
    taskQueue: QUEUES.host,
    waiting: '[dependencies] the daily check has not started yet',
    refused: 'Starting the daily check of dependencies',
    stopsNaming: deps.stopsNaming,
  });
  const presence = presenceAtRoot(deps.io, db.instances, deps.mail, settings.tests.unreachableAfterMs);
  let tellInstance: InstancesWiring['tellInstance'];
  const provider = deps.provider;
  if (!provider) throw new Error('root holds the instances, and it has no OpenID provider to register them and check their tokens with');
  const instanceService = new InstanceService(db, {
    connected: presence.connected.bind(presence),
    serviceChanged: deps.instanceArrived,
    rootUrl: publicUrl,
    rootPublicKeys: () => identity.publicKeys().map((key) => key.publicKey),
    meshLoginServer: isOff(settings.mesh) ? undefined : settings.mesh.loginServer,
    registry: root.registry,
    imageTag: root.imageTag,
    releases: releaseCatalogue,
    notices: withdrawalNotices,
    domain: routingDomain,
    siteNames,
    serviceCaller: (token) => provider.serviceCaller(token),
    registrationCode: (instance) => provider.registrationCode(instance),
    dataKey: settings.keys.data,
    reach,
    installs: deps.installs,
    tell: (instanceId, event) => tellInstance?.(instanceId, event),
  }, undefined, instanceRoutes?.changed.bind(instanceRoutes));
  instanceRoutes?.start();
  tellInstance = wireInstancePresence(deps.io, presence, {
    caller: (instanceId, token) => instanceService.presenceCaller(instanceId, token),
    removals: (on) => db.instances.watchInstanceRemovals(on),
    arrived: deps.instanceArrived,
  });
  presence.start().catch((err: Error) => console.warn(`[instance-presence] ${err.message}`));

  const peopleChanged = peopleChangedAtRoot(deps.io, tellInstance);
  const people = new People({ store: db.accounts, principalFor: deps.auth.principalFor, mail: deps.mail, provider, changed: peopleChanged, rootUrl: publicUrl });
  app.use('/api/people', peopleRouter({ people, standingOf: identity.standingOf.bind(identity) }));

  const mailReputation = isOff(root.mailReputation) ? undefined : new MailReputation(root.mailReputation);
  if (mailReputation && role.role === 'root') void mailReputation.check().catch((err: Error) => console.warn(`[mail] the check of root's mail could not finish: ${err.message}`));
  app.use('/api/instances', instancesRouter({ instances: instanceService, mailLimit: new InstanceMailLimit(), chart: instanceChart.path, chartOf: (imageTag) => releaseCatalogue.chartFile(imageTag), mail: deps.mail, operatorOnly: deps.auth.requireOperator('manage-accounts'), administers: deps.auth.requireOperator('administer'), dependencies: dependencyWatch, mailReputation, ownerRemoval: deps.ownerRemoval, appClients: provider, people, security: new SecurityEvents({ store: db.accounts }) }));
  return { instanceService, tellInstance, peopleChanged };
}

export const instanceRoom = (instanceId: string): string => `instance:${instanceId}`;

export interface PresenceCaller {
  instance: InstanceRecord;
  until: number;
}

export interface InstancePresenceWiring {
  caller: (instanceId: string, token: string) => Promise<PresenceCaller | undefined>;
  removals: (on: (instanceId: string) => void) => Watching;
  arrived?: ((instance: InstanceRecord) => void) | undefined;
  now?: (() => number) | undefined;
}

interface Admitted {
  instance: InstanceRecord;
  until: number;
  owed: Array<{ event: string; said: unknown }>;
}

export function wireInstancePresence(
  io: Pick<SocketServer, 'of'>,
  presence: Pick<InstancePresence, 'arrived' | 'left'>,
  wiring: InstancePresenceWiring,
): TellInstance {
  const { caller } = wiring;
  const now = wiring.now ?? (() => Date.now());
  const namespace = io.of(PRESENCE_NAMESPACE);
  const admitted = new WeakMap<object, Admitted>();
  namespace.use((socket, next) => {
    const auth = presenceAuth(socket.handshake.auth);
    if (!auth) return next(new Error('Unauthorized'));
    caller(auth.instanceId, auth.token).then((found) => {
      if (!found) return next(new Error('Unauthorized'));
      admitted.set(socket, { instance: found.instance, until: found.until, owed: [] });
      next();
    }, (err: Error) => {
      console.warn(`[instance-presence] ${auth.instanceId}'s connection could not be checked: ${err.message}`);
      next(new Error('root could not check this instance just now; it connects again by itself'));
    });
  });
  namespace.on('connection', (socket) => {
    const held = admitted.get(socket);
    if (!held) {
      socket.disconnect(true);
      return;
    }
    const { instance } = held;
    socket.use(([event], next) => {
      if (event === PRESENCE_TOKEN || held.until > now()) return next();
      socket.disconnect(true);
    });
    socket.on(PRESENCE_TOKEN, (token: unknown) => {
      const fresh = typeof token === 'string' && token ? caller(instance.id, token) : Promise.resolve(undefined);
      fresh.then((found) => {
        if (!found || found.instance.id !== instance.id || found.until <= now()) {
          socket.disconnect(true);
          return;
        }
        held.until = found.until;
        for (const { event, said } of held.owed.splice(0)) socket.emit(event, said);
      }, (err: Error) => {
        console.warn(`[instance-presence] ${instance.id}'s fresh token could not be checked: ${err.message}; it connects again by itself`);
        socket.disconnect(true);
      });
    });
    void presence.arrived(instance, socket.id);
    void socket.join(instanceRoom(instance.id));
    wiring.arrived?.(instance);
    socket.on('disconnect', () => { void presence.left(instance.id, socket.id); });
  });
  wiring.removals((instanceId) => { namespace.in(instanceRoom(instanceId)).disconnectSockets(true); });
  return (instanceId, event, said) => {
    for (const socket of namespace.sockets.values()) {
      const held = admitted.get(socket);
      if (held?.instance.id !== instanceId) continue;
      if (held.until > now()) {
        socket.emit(event, said);
        continue;
      }
      if (held.owed.length === 0) socket.emit(PRESENCE_RENEW);
      held.owed.push({ event, said });
    }
  };
}
