import { randomUUID } from 'node:crypto';
import { localCommands, untilFound, waiting } from '@koala/provision';
import { containerProvider, throwawayLabel, type ContainerContext, type ContainerProvider } from '@koala/provision/testing';
import type { SignInBundle } from '../../infrastructure/index.js';
import type { AccessRevoked, Database, DeploymentMetadata, Share, ShareKey, UserMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { backchannelLogoutUriOf } from '../lib/oidc.js';
import { APP_APIS, type AppHttp } from '../services/app-apis.js';
import type { AppRunners } from '../services/AppAccounts.js';
import { AppSignIn } from '../services/AppSignIn.js';
import { rootOnLoopback, type RootOnLoopback } from './root-on-loopback.js';

export interface AppThroughRoot {
  instanceId: string;
  ownerId: string;
  app: string;
  redirectPaths: readonly string[];
  tokenAuth: 'client_secret_basic' | 'client_secret_post';
}

export type PodCommands = (container: string, command: readonly string[]) => Promise<void>;

export interface AppBehindRoot extends AppThroughRoot {
  cookieKey: string;
  people: readonly UserMetadata[];
  deployment: DeploymentMetadata;
  signingIn: () => string;
  rootHost?: string | undefined;
  reachedAt?: string | undefined;
  inPod?: ((bundle: SignInBundle) => PodCommands) | undefined;
}

export interface AppRootedOnLoopback {
  db: Database;
  root: RootOnLoopback;
  appSignIn: AppSignIn;
  reach: AppRunners;
  setUp(): Promise<void>;
  readdressed(addresses: Partial<DeploymentMetadata>): Promise<void>;
  shared(personId: string, email: string, as: string): Promise<void>;
  roleGiven(personId: string, as: string): Promise<void>;
  lowered(personId: string, as: string): Promise<void>;
  removed(personId: string): Promise<void>;
  revoked(personId: string, because: 'signed-out-everywhere' | 'password-or-2fa' | 'account-removed'): Promise<void>;
  removedForGood(personId: string): Promise<void>;
}

export async function appBehindRoot(behind: AppBehindRoot): Promise<AppRootedOnLoopback> {
  const appAt = behind.deployment.localExposureUrl;
  if (!appAt) throw new Error(`${behind.app} is reached at its local address, and its deployment names none`);
  const db = memoryDatabase();
  for (const person of behind.people) await db.accounts.saveUser(person);
  const root = await rootOnLoopback(db, behind.cookieKey, behind.signingIn, behind.rootHost);
  await db.infrastructure.saveDeployment(behind.deployment);
  const appSignIn = appSignInThroughRoot(root, db, behind);
  const http: AppHttp = (path, init) => fetch(`${behind.reachedAt ?? appAt}${path}`, init);
  const noCommands = async (): Promise<void> => { throw new Error(`${behind.app} is reached through its API, never a command`); };
  let pod: PodCommands | undefined;
  const commands: PodCommands = async (container, command) => {
    if (!behind.inPod) return noCommands();
    if (!pod) throw new Error(`${behind.app}'s pod holds no sign-in to run ${command.join(' ')} with until it is set up`);
    return pod(container, command);
  };
  const reach: AppRunners = { exec: (_dep, container, command) => commands(container, command), at: async () => http };
  const appId = behind.deployment.id;
  const shareKey = (personId: string): ShareKey => ({ instanceId: behind.instanceId, to: { kind: 'app', id: appId }, personId });
  const logoutsTaken = async (narrowing: Promise<void>): Promise<void> => {
    await narrowing;
    await root.rp.deliverLogouts();
    const waitingLogouts = await root.rp.appLogoutsWaiting(behind.instanceId);
    if (waitingLogouts.length > 0) throw new Error(`root could not hand ${behind.app} its logouts: ${JSON.stringify(waitingLogouts)}`);
  };
  const instanceHears = (event: Omit<AccessRevoked, 'at'>, at: string) => appSignIn.revoked({ ...event, at }, reach);
  const revoked = async (personId: string, because: 'signed-out-everywhere' | 'password-or-2fa' | 'account-removed'): Promise<void> => {
    const at = new Date().toISOString();
    await logoutsTaken(root.rp.revoke({ personId, because, at }));
    await instanceHears({ personId, because }, at);
  };
  const setUp = async (): Promise<void> => {
    const ensured = await appSignIn.ensure(appId);
    if (!ensured || 'waiting' in ensured) throw new Error(`the exposed ${behind.app} got no sign-in: ${JSON.stringify(ensured)}`);
    pod = behind.inPod?.(ensured.bundle);
    await appSignIn.applyAfterReady(appId, ensured.bundle, { exec: commands, at: async () => http });
  };
  return {
    db, root, appSignIn, reach, setUp,
    async readdressed(addresses) {
      await db.infrastructure.saveDeploymentInfo({ ...addresses, id: appId });
      await setUp();
    },
    async shared(personId, email, as) {
      const code = `h-${personId}-${randomUUID()}`;
      await db.accounts.saveInvite({ id: `i-${code}`, codeHash: code, createdBy: behind.ownerId, createdAt: '2026-12-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', email, app: { instanceId: behind.instanceId, app: appId, name: behind.deployment.name, as } });
      if (!(await db.accounts.joinByInvite(code, personId, '2026-12-20T01:00:00.000Z'))) throw new Error(`${personId} could not join the shared ${behind.app}`);
    },
    async roleGiven(personId, as) {
      if (!(await db.accounts.setShareRole(shareKey(personId), { as }))) throw new Error(`${personId} holds no share of ${behind.app} to change`);
    },
    async lowered(personId, as) {
      const lowered: Share | undefined = await db.accounts.setShareRole(shareKey(personId), { as });
      if (!lowered) throw new Error(`${personId} holds no share of ${behind.app} to lower`);
      const at = new Date().toISOString();
      await logoutsTaken(root.rp.narrowed(lowered, at));
      await instanceHears({ personId, because: 'app-role-lowered', appId }, at);
    },
    async removed(personId) {
      const removed: Share | undefined = await db.accounts.removeShare(shareKey(personId));
      if (!removed) throw new Error(`${personId} holds no share of ${behind.app} to remove`);
      const at = new Date().toISOString();
      await logoutsTaken(root.rp.removedFrom(removed, at));
      await instanceHears({ personId, because: 'removed-from-app', appId }, at);
    },
    revoked,
    removedForGood: (personId) => revoked(personId, 'account-removed'),
  };
}

function appSignInThroughRoot(root: RootOnLoopback, db: Database, through: AppThroughRoot): AppSignIn {
  const { rp, rootUrl, issuer, dataKey } = root;
  const redirectsOf = (hosts: readonly string[]) => hosts.flatMap((host) => through.redirectPaths.map((path) => `${host.replace(/\/+$/, '')}${path}`));
  return new AppSignIn({
    db,
    rootUrl,
    dataKey,
    apis: APP_APIS,
    clients: {
      create: async (input) => {
        if (input.kind !== 'app-sso') throw new Error(`${through.app} signs people in, so its client is an app-sso one`);
        const redirectUris = redirectsOf(input.hosts);
        const created = await rp.createAppClient({ instanceId: through.instanceId, ownerId: through.ownerId, deploymentId: input.deploymentId, kind: 'app-sso', name: input.name, appType: input.appType, authMethod: through.tokenAuth, redirectUris, backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, input.backChannelPath) });
        return { ...created, issuer, tokenEndpoint: `${issuer}/token` };
      },
      updateHosts: async (clientId, hosts, about) => {
        const redirectUris = redirectsOf(hosts);
        const updated = await rp.updateAppSignInClient(through.instanceId, clientId, { redirectUris, projectId: about.projectId, backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, about.backChannelPath) });
        if (!updated) throw new Error(`the ${through.app} client is gone`);
        return updated;
      },
      revokeForDeployment: async (deploymentId) => { await rp.revokeDeploymentAppClients(through.instanceId, deploymentId); },
    },
  });
}

export interface AppContainers {
  started(name: string, image: string, run: readonly string[], command?: readonly string[]): Promise<ContainerProvider>;
  ended(): Promise<string | undefined>;
  untilAnswering(what: string, url: string): Promise<void>;
  removed(): Promise<void>;
}

export function appContainers(prefix: string): AppContainers {
  const ctx: ContainerContext = { commands: localCommands(process.env) };
  const quiet = { line: () => undefined };
  const containers: ContainerProvider[] = [];
  const ended = async (): Promise<string | undefined> => {
    for (const container of containers) {
      const why = await container.ended(ctx, quiet);
      if (why) return why;
    }
    return undefined;
  };
  return {
    async started(name, image, run, command = []) {
      const container = containerProvider({ name: `koala-${prefix}-${name}-${randomUUID().slice(0, 8)}`, image, run: [...throwawayLabel(), '--network', 'host', ...run], command, publish: [] });
      containers.push(container);
      await container.start(ctx, quiet);
      return container;
    },
    ended,
    async untilAnswering(what, url) {
      await untilFound(`${what} answering`, async () => {
        const answered = await fetch(url).catch((err: Error & { cause?: { code?: string } }) => {
          if (err.cause?.code === 'ECONNREFUSED') return undefined;
          throw err;
        });
        if (!answered) return waiting(`${what} is not listening yet`);
        return answered.ok ? true : waiting(`${url} answered ${answered.status}`);
      }, ended);
    },
    async removed() {
      for (const container of [...containers].reverse()) if (container.remove) await container.remove(ctx, quiet);
    },
  };
}
