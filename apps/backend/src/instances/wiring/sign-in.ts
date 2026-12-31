import crypto from 'crypto';
import { decodeJwt } from 'jose';
import { ignore } from '@koala/engine-core/failures';
import { SIGN_INS_CHANGED } from '@koala/engine-core/socket-again';
import { userRoom, type SocketLike } from '../../engine-host/temporal/stream-worker.js';
import type { AccessRevocations, BrowserSessions, Database, DependencyReporter, InstanceClient, LocalAgentDeviceMetadata, Off, PlatformKeys, RoleConfig, SecretKey } from '../../platform/index.js';
import type { SignInsSeen } from '../../accounts/index.js';
import { ODOO_PROJECT_APP } from '../../releases/index.js';
import { namespaceOf, tellDeploymentChanged, type AppApi } from '../../infrastructure/index.js';
import { APP_APIS, type AppHttp } from '../services/app-apis.js';
import { AppAccountKeeper } from '../services/AppAccountKeeper.js';
import type { AppExec, AppRunners } from '../services/AppAccounts.js';
import type { HandOver } from '../services/EdgeAuthService.js';
import { AppOAuthClients } from '../services/AppOAuthClients.js';
import { AppSignIn } from '../services/AppSignIn.js';
import { EdgeRevocations } from '../services/EdgeRevocations.js';
import { RootClient } from '../services/RootClient.js';
import { rootIssuerOf } from '@koala/engine-core/root-client';
import { CLI_TOKEN_SCOPE, publicJwkOf, ROOT_WEB_CLIENT } from '../lib/oidc.js';
import type { IdentityKeyPair } from '../lib/identity-token.js';
import { RootProvider, type MachineTokens } from '../services/RootProvider.js';
import type { InstanceReach } from '../services/InstanceReach.js';
import { RootSignIn, type RootSignInDeps } from '../services/RootSignIn.js';
import { RunBearers } from '../services/RunBearers.js';
import { CliBearers } from '../services/CliBearers.js';
import type { BearerSignIn, ClaimSettings } from '../../platform/index.js';

const currentOf = (key: PlatformKeys['session']): string => (typeof key === 'string' ? key : key.current);

const saidOnSignIn = (message: string): void => { console.warn(`[sign-in] ${message}`); };

export function rootProviderFor(deps: { role: RoleConfig; publicUrl: string; keys: Pick<PlatformKeys, 'session' | 'data'>; db: Database; proxied: boolean; reach: InstanceReach; webKeys: IdentityKeyPair; machineTokens: MachineTokens; signIns: SignInsSeen }): RootProvider | undefined {
  if (deps.role.role !== 'root' || !deps.role.signing) return undefined;
  return new RootProvider({
    issuer: rootIssuerOf(deps.publicUrl),
    signing: deps.role.signing,
    appSigning: deps.role.appSigning,
    appSigningPrevious: deps.role.appSigningPrevious,
    cookieKey: Buffer.from(crypto.hkdfSync('sha256', currentOf(deps.keys.session), 'koala-sign-in-provider', 'cookies', 32)).toString('hex'),
    proxied: deps.proxied,
    reach: deps.reach,
    web: { publicUrl: deps.publicUrl, key: publicJwkOf(deps.webKeys) },
    dataKey: deps.keys.data,
    machineTokens: deps.machineTokens,
    signIns: deps.signIns,
  }, deps.db);
}

export const signInsToldOn = (io: SocketLike): SignInsSeen['changed'] => (personId) => { io.to(userRoom(personId)).emit(SIGN_INS_CHANGED); };

export interface MeshAddressCheck {
  checkMeshAddress(machine: LocalAgentDeviceMetadata): Promise<void>;
}

export const machineTokensCheckedBy = (accounts: () => MeshAddressCheck | undefined): MachineTokens => ({
  issued: async (machine) => {
    const checking = accounts();
    if (!checking) throw new Error('this root keeps no machines\' accounts, so it checks no machine\'s mesh address');
    await checking.checkMeshAddress(machine);
  },
});

export const toOwnProvider =(served: () => string): typeof fetch => (url, init) => {
  const asked = new URL(url instanceof Request ? url.url : url);
  const at = new URL(served());
  asked.protocol = at.protocol;
  asked.host = at.host;
  return fetch(asked, init);
};

export function rootWebSignInFor(deps: { publicUrl: string; webKeys: IdentityKeyPair; keys: Pick<PlatformKeys, 'data'>; db: Database; revocations: AccessRevocations; reach: typeof fetch } & Pick<RootSignInDeps, 'sessions' | 'dependency'>): RootSignIn {
  const rootUrl = deps.publicUrl.replace(/\/+$/, '');
  return new RootSignIn({
    kind: 'root-web',
    clientId: ROOT_WEB_CLIENT,
    rootUrl,
    publicUrl: rootUrl,
    clientKeys: deps.webKeys,
    registrationCode: '',
    dataKey: deps.keys.data,
    reach: deps.reach,
  }, { store: deps.db, sessions: deps.sessions, revocations: deps.revocations, dependency: deps.dependency });
}

export function rootSignInFor(deps: { role: RoleConfig; client: InstanceClient | undefined; keys: Pick<PlatformKeys, 'data'>; db: Database; revocations: AccessRevocations; publicUrl: string } & Pick<RootSignInDeps, 'sessions' | 'dependency'>): RootSignIn | undefined {
  const { role } = deps;
  if (role.role !== 'instance' || !role.instance || !deps.client) return undefined;
  const signIn = new RootSignIn({
    kind: 'instance',
    clientId: role.instance.id,
    rootUrl: role.instance.rootUrl,
    publicUrl: deps.publicUrl,
    owner: role.instance.ownerId,
    clientKeys: deps.client.keys,
    registrationCode: deps.client.registrationCode,
    dataKey: deps.keys.data,
  }, { store: deps.db, sessions: deps.sessions, revocations: deps.revocations, dependency: deps.dependency });
  signIn.keepRegistering(saidOnSignIn);
  return signIn;
}

export function runBearersFor(signIn: RootSignIn | undefined, db: Database, claims: ClaimSettings): ((token: string) => Promise<BearerSignIn>) | undefined {
  if (!signIn) return undefined;
  const runs = new RunBearers({ tokens: signIn, grantOfRun: (runId) => db.engine.getRunGrantOfRun(runId), accounts: db.accounts, claims });
  const cli = new CliBearers({ tokens: signIn, accounts: db.accounts, revocations: new EdgeRevocations(db), ownerId: claims.instanceOwnerId });
  return (token) => (cliToken(token) ? cli.signIn(token) : runs.signIn(token));
}

const cliToken = (token: string): boolean => {
  let scope: unknown;
  try {
    scope = (decodeJwt(token) as { scope?: unknown }).scope;
  } catch (err) {
    ignore('a bearer that decodes to no scope is not the CLI\'s, so it goes to the run bearers and is refused there')(err);
  }
  return typeof scope === 'string' && scope.split(/\s+/).includes(CLI_TOKEN_SCOPE);
};

export function rootTokenOf(signIn: Pick<RootSignIn, 'serviceToken'>): () => Promise<string>;
export function rootTokenOf(signIn: Pick<RootSignIn, 'serviceToken'> | undefined): (() => Promise<string>) | undefined;
export function rootTokenOf(signIn: Pick<RootSignIn, 'serviceToken'> | undefined): (() => Promise<string>) | undefined {
  return signIn ? () => signIn.serviceToken() : undefined;
}

export function instanceRootClientFor(deps: { role: RoleConfig; client: InstanceClient | undefined; publicUrl: string }): RootClient | undefined {
  const instance = deps.role.instance;
  if (deps.role.role !== 'instance' || !instance || !deps.client) return undefined;
  const rootClient = new RootClient({
    kind: 'instance',
    clientId: instance.id,
    rootUrl: instance.rootUrl,
    publicUrl: deps.publicUrl,
    owner: instance.ownerId,
    keys: deps.client.keys,
    registrationCode: deps.client.registrationCode,
  });
  rootClient.keepRegistering(saidOnSignIn);
  return rootClient;
}

export function workerAppSignIn(deps: { role: RoleConfig; root: Pick<RootClient, 'serviceToken'> | undefined; db: Database; dataKey: SecretKey; dependency: DependencyReporter }): AppSignIn | Off {
  const instance = deps.role.instance;
  if (!instance) return { off: 'root deploys no apps, so it signs no one in to one' };
  if (!deps.root) return { off: 'this process holds no client of root, so it cannot register an app\'s sign-in there' };
  return instanceAppSignIn({ rootUrl: instance.rootUrl, instanceId: instance.id, token: rootTokenOf(deps.root), db: deps.db, dataKey: deps.dataKey, dependency: deps.dependency }).signIn;
}

export function instanceAppSignIn(deps: { rootUrl: string; instanceId: string; token: () => Promise<string>; db: Database; dataKey: SecretKey; dependency: DependencyReporter; io?: Parameters<typeof tellDeploymentChanged>[0] }): { clients: AppOAuthClients; signIn: AppSignIn } {
  const clients = new AppOAuthClients({ rootUrl: deps.rootUrl, instanceId: deps.instanceId, token: deps.token, dependency: deps.dependency }, new EdgeRevocations(deps.db));
  return { clients, signIn: new AppSignIn({ db: deps.db, clients, rootUrl: deps.rootUrl, dataKey: deps.dataKey, apis: APP_APIS, told: (ownerId) => tellDeploymentChanged(deps.io, ownerId) }) };
}

export const appReach = (deps: { exec: AppExec; apiAt: (clusterId: string, namespace: string, api: AppApi) => Promise<AppHttp> }): AppRunners =>
  ({ exec: deps.exec, at: (dep, api) => deps.apiAt(dep.clusterId, namespaceOf(dep), api) });

export const handsOver = (signIn: Pick<AppSignIn, 'handOver'> | undefined, reach: AppRunners): HandOver | undefined =>
  (signIn ? (deploymentId, person) => signIn.handOver(deploymentId, person, reach) : undefined);

export async function appAccountsKept(deps: {
  signIn: AppSignIn;
  db: Pick<Database, 'instances'>;
  revocations: Pick<AccessRevocations, 'listen'>;
  sessions: Pick<BrowserSessions, 'onAdmitted'>;
  reach: AppRunners;
}): Promise<AppAccountKeeper> {
  const keeper = new AppAccountKeeper({
    signIn: deps.signIn,
    reach: deps.reach,
    watch: (on) => deps.db.instances.watchAppAccounts(on),
    problem: (what) => { console.warn(`[app-accounts] ${what}`); },
  });
  deps.revocations.listen(keeper.revoked);
  deps.sessions.onAdmitted(keeper.admitted);
  await keeper.start();
  return keeper;
}

export interface SignInFollows {
  deployments: Pick<Database['infrastructure'], 'getDeployments'>;
  signIn: Pick<AppSignIn, 'recordApplied'> | undefined;
  releases: { signInAgain(ownerId: string, projectId: string): Promise<{ started: true } | { waiting: string }> };
  configs: { syncConfig(deploymentId: string): Promise<unknown>; syncSignIn(deploymentId: string): Promise<unknown> };
}

export class SignInFollowing {
  private follows: SignInFollows | undefined;

  followWith(follows: SignInFollows): void {
    this.follows = follows;
  }

  readonly changed = async (deploymentId: string, why: 'changed' | 'asked'): Promise<void> => {
    const follows = this.follows;
    if (!follows) throw new Error('sign-in cannot follow an app\'s address before Koala has finished starting');
    const dep = (await follows.deployments.getDeployments()).find((entry) => entry.id === deploymentId);
    if (!dep) return;
    if (dep.appType === ODOO_PROJECT_APP) {
      if (!dep.gitappProjectId || !dep.ownerId) throw new Error(`${dep.name} is a project's app with no project or owner recorded, so sign-in cannot follow its address`);
      const { signIn } = follows;
      if (!signIn) throw new Error('this Koala holds no client of root, so it cannot sign anyone in to an app');
      await signIn.recordApplied(dep.id, { status: 'running' });
      const outcome = await follows.releases.signInAgain(dep.ownerId, dep.gitappProjectId).catch(async (err: unknown) => {
        await signIn.recordApplied(dep.id, { status: 'failed', error: (err as Error).message });
        throw err;
      });
      if ('waiting' in outcome) await signIn.recordApplied(dep.id, { status: 'waiting', why: outcome.waiting });
      return;
    }
    await (why === 'asked' ? follows.configs.syncConfig(deploymentId) : follows.configs.syncSignIn(deploymentId));
  };
}
