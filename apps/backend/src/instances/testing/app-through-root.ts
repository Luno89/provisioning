import { randomUUID } from 'node:crypto';
import { localCommands, untilFound, waiting } from '@koala/provision';
import { containerProvider, throwawayLabel, type ContainerContext, type ContainerProvider } from '@koala/provision/testing';
import type { Database, DeploymentMetadata, UserMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { backchannelLogoutUriOf } from '../lib/oidc.js';
import { APP_APIS } from '../services/app-apis.js';
import { AppSignIn } from '../services/AppSignIn.js';
import { rootOnLoopback, type RootOnLoopback } from './root-on-loopback.js';

export interface AppThroughRoot {
  instanceId: string;
  ownerId: string;
  app: string;
  redirectPaths: readonly string[];
}

export interface AppBehindRoot extends AppThroughRoot {
  cookieKey: string;
  people: readonly UserMetadata[];
  deployment: DeploymentMetadata;
  signingIn: () => string;
}

export interface AppRootedOnLoopback {
  db: Database;
  root: RootOnLoopback;
  appSignIn: AppSignIn;
}

export async function appBehindRoot(behind: AppBehindRoot): Promise<AppRootedOnLoopback> {
  const db = memoryDatabase();
  for (const person of behind.people) await db.accounts.saveUser(person);
  const root = await rootOnLoopback(db, behind.cookieKey, behind.signingIn);
  await db.infrastructure.saveDeployment(behind.deployment);
  return { db, root, appSignIn: appSignInThroughRoot(root, db, behind) };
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
        const created = await rp.createAppClient({ instanceId: through.instanceId, ownerId: through.ownerId, deploymentId: input.deploymentId, kind: 'app-sso', name: input.name, appType: input.appType, authMethod: 'client_secret_basic', redirectUris, backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, input.backChannelPath) });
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
