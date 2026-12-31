import { createHash } from 'node:crypto';
import { decryptValue, encryptValue, looksEncrypted, type AccessRevoked, type Database, type DeploymentMetadata, type SecretKey } from '../../platform/index.js';
import { CannotBeDone, KeepsItsOwnLogin } from '../lib/app-accounts.js';
import {
  backChannelPathOf, builtInSignInOf, koalaSetsUp, renderSignInBundle, signInClientOf, validateAppSignIn,
  type AfterReadyApiStep, type AppApi, type AppSignIn as AppSignInSpec, type SignInBundle, type SignInKoalaSetsUp, type SignInValues,
} from '../../infrastructure/index.js';
import { deploymentPublicHosts } from '../lib/edge-auth.js';
import { OIDC_PATH } from '../lib/oidc.js';
import { AppAccounts, type AppAccountsDeps, type AppApiAt, type AppHeld, type AppRunners, type PersonAdmitted } from './AppAccounts.js';
import type { AppSession } from '../lib/app-session-page.js';
import { makesAccounts, type AppAdapter, type AppAdmin, type AppHttp } from './app-apis.js';
import type { AppOAuthClients } from './AppOAuthClients.js';

export interface AppSignInDeps {
  db: Pick<Database, 'infrastructure' | 'accounts' | 'instances'>;
  clients: Pick<AppOAuthClients, 'create' | 'updateHosts' | 'revokeForDeployment'>;
  rootUrl: string;
  dataKey: SecretKey;
  apis: Readonly<Record<string, AppAdapter>>;
  told?: AppAccountsDeps['told'];
}

export interface AfterReadyRunners {
  exec: (container: string, command: readonly string[]) => Promise<void>;
  at: (api: AppApi) => Promise<AppHttp>;
}

export type ProjectSignInReady =
  | { secret: Record<string, unknown>; checksum: string; commands: readonly (readonly string[])[] }
  | { waiting: string };

export const NO_ADDRESS_YET = 'sign-in through Koala is set up once the project has an address';
export const APP_NO_ADDRESS_YET = 'sign-in through Koala is set up once the app has an address';

export function signInSecretOf(bundle: SignInBundle): Record<string, unknown> {
  return { apiVersion: 'v1', kind: 'Secret', metadata: { name: bundle.secretName }, type: 'Opaque', stringData: bundle.secretData };
}

export function signInChecksumOf(bundle: SignInBundle): string {
  const data = Object.fromEntries(Object.entries(bundle.secretData).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha256').update(JSON.stringify({ name: bundle.secretName, data, env: bundle.env, mounts: bundle.mounts, afterReady: bundle.afterReady })).digest('hex');
}

export interface EnsuredAppSignIn {
  bundle: SignInBundle;
  spec: SignInKoalaSetsUp;
  hosts: string[];
  clientId: string;
  created: boolean;
}

export interface SyncedAppSignIn {
  synced: boolean;
  needsConfigSync: boolean;
  ensured?: EnsuredAppSignIn | undefined;
}

export type AppliedSignInState =
  | { status: 'running' }
  | { status: 'applied' }
  | { status: 'failed'; error: string }
  | { status: 'waiting'; why: string };

function originOf(raw: string | undefined): string | undefined {
  if (!raw || !URL.canParse(raw)) return undefined;
  return new URL(raw).origin;
}

export function deploymentSignInHosts(dep: Pick<
  DeploymentMetadata,
  'isExposedPublicly' | 'publicHostname' | 'publicExposureUrl' | 'previewPublicUrl' | 'isExposedLocally' | 'localExposureUrl' | 'previewLocalUrl'
>): string[] {
  const ordered: string[] = [];
  const add = (origin: string | undefined) => {
    if (origin && !ordered.includes(origin)) ordered.push(origin);
  };
  if (dep.isExposedPublicly) {
    add(originOf(dep.publicExposureUrl));
    for (const host of deploymentPublicHosts(dep)) add(`https://${host}`);
    add(originOf(dep.previewPublicUrl));
  }
  if (dep.isExposedLocally) {
    add(originOf(dep.localExposureUrl));
    add(originOf(dep.previewLocalUrl));
  }
  return ordered;
}

export async function appSignInSpecOf(db: { infrastructure: Pick<Database['infrastructure'], 'getAppSpecs'> }, appType: string | undefined): Promise<AppSignInSpec | undefined> {
  if (!appType) return undefined;
  const stored = (await db.infrastructure.getAppSpecs()).find((spec) => spec.id === appType);
  if (stored?.signIn) {
    const builtIn = builtInSignInOf(appType) !== undefined;
    const problems = validateAppSignIn(stored.signIn, { builtIn });
    if (problems.length > 0) throw new Error(`invalid sign-in spec for ${appType}: ${problems.join('; ')}`);
    return stored.signIn;
  }
  return builtInSignInOf(appType);
}

export class AppSignIn {
  private readonly accounts: AppAccounts;

  constructor(private readonly deps: AppSignInDeps) {
    this.accounts = new AppAccounts({
      db: deps.db,
      told: deps.told,
      held: () => this.heldApps(),
      adapterOf: (api) => this.adapterOf(api),
      keyOf: (dep, adapter) => this.keyOf(dep, adapter),
      passwords: { seal: (plain) => encryptValue(plain, deps.dataKey), open: (sealed) => decryptValue(sealed, deps.dataKey) },
    });
  }

  private specOf(dep: DeploymentMetadata): Promise<AppSignInSpec | undefined> {
    return appSignInSpecOf(this.deps.db, dep.appType);
  }

  private plainSecret(raw: string): string {
    return looksEncrypted(raw) ? decryptValue(raw, this.deps.dataKey) : raw;
  }

  async ensure(deploymentId: string): Promise<EnsuredAppSignIn | { waiting: string } | undefined> {
    const dep = (await this.deps.db.infrastructure.getDeployments()).find((entry) => entry.id === deploymentId);
    if (!dep || !dep.appType) return undefined;
    const spec = await this.specOf(dep);
    const client = signInClientOf(spec);
    if (!koalaSetsUp(spec) || !client) return undefined;

    const hosts = deploymentSignInHosts(dep);
    if (hosts.length === 0) return { waiting: APP_NO_ADDRESS_YET };

    const owner = dep.ownerId ? await this.deps.db.accounts.getUserById(dep.ownerId) : undefined;
    if (!owner) throw new Error(`deployment ${dep.name} has no owner account for OIDC sign-in`);
    if (!owner.email) throw new Error(`${dep.name}'s sign-in cannot be set up: this Koala does not know its owner's email now that somebody else has the one it knew: sign in to this Koala again`);

    let clientId = dep.ssoClientId;
    let clientSecret = dep.ssoClientSecret ? this.plainSecret(dep.ssoClientSecret) : undefined;
    let created = false;
    const backChannelPath = backChannelPathOf(spec);
    const about = { ...(dep.gitappProjectId ? { projectId: dep.gitappProjectId } : {}), ...(backChannelPath ? { backChannelPath } : {}) };
    if (clientId && clientSecret) {
      await this.deps.clients.updateHosts(clientId, hosts, about);
    } else {
      const registered = await this.deps.clients.create({
        deploymentId: dep.id,
        kind: 'app-sso',
        name: dep.name,
        appType: dep.appType,
        hosts,
        ...about,
      });
      clientId = registered.clientId;
      clientSecret = registered.clientSecret;
      created = true;
      await this.deps.db.infrastructure.saveDeploymentInfo({
        id: dep.id,
        ssoMode: spec.method,
        ssoClientId: clientId,
        ssoClientSecret: clientSecret,
      });
    }

    const issuer = `${this.deps.rootUrl.replace(/\/+$/, '')}${OIDC_PATH}`;
    const appUrl = hosts[0]!;
    const redirectUri = `${appUrl}${client.redirectPaths[0]}`;
    const values: SignInValues = {
      KOALA_OIDC_ISSUER: issuer,
      KOALA_OIDC_DISCOVERY_URL: `${issuer}/.well-known/openid-configuration`,
      KOALA_OIDC_CLIENT_ID: clientId,
      KOALA_OIDC_CLIENT_SECRET: clientSecret,
      KOALA_OIDC_SCOPES: client.scopes.join(' '),
      KOALA_OIDC_REDIRECT_URI: redirectUri,
      KOALA_APP_URL: appUrl,
      KOALA_APP_HOSTS: hosts.join(' '),
      KOALA_OWNER_SUB: owner.id,
      KOALA_OWNER_EMAIL: owner.email,
      KOALA_OWNER_NAME: owner.email.split('@')[0] || owner.email,
    };

    const bundle = renderSignInBundle(dep.appType, spec, values);
    return { bundle, spec, hosts, clientId, created };
  }

  async syncHosts(deploymentId: string): Promise<SyncedAppSignIn> {
    const ensured = await this.ensure(deploymentId);
    if (!ensured) return { synced: false, needsConfigSync: false };
    if ('waiting' in ensured) {
      await this.recordApplied(deploymentId, { status: 'waiting', why: ensured.waiting });
      return { synced: false, needsConfigSync: false };
    }
    return {
      synced: true,
      needsConfigSync: ensured.created || ensured.spec.addressInConfig,
      ensured,
    };
  }

  async applyAfterReady(deploymentId: string | undefined, bundle: SignInBundle, run: AfterReadyRunners): Promise<void> {
    for (const step of bundle.afterReady) {
      if (step.kind === 'exec') await run.exec(step.container, step.command);
      else await this.setUpApi(deploymentId, step, run);
    }
  }

  private async setUpApi(deploymentId: string | undefined, step: AfterReadyApiStep, run: AfterReadyRunners): Promise<void> {
    const dep = deploymentId ? (await this.deps.db.infrastructure.getDeployments()).find((entry) => entry.id === deploymentId) : undefined;
    if (!dep) throw new Error('an app set up through its own API needs its deployment record, to keep the key Koala holds to that API');
    const keep = async (admin: AppAdmin): Promise<void> => {
      await this.deps.db.infrastructure.saveDeploymentInfo({
        id: dep.id,
        ...(admin.password ? { appAdminPassword: admin.password } : {}),
        ...(admin.apiKey ? { appApiKey: admin.apiKey } : {}),
      });
    };
    const adapter = this.adapterOf(step.api);
    const http = await run.at(step.api);
    if (makesAccounts(adapter)) return this.takeOver(dep.id, () => adapter.takeOver(http, this.adminOf(dep), keep));
    if (!step.given) throw new CannotBeDone(`${dep.name}'s sign-in is set up with a client of root, and none was handed over`);
    await adapter.setUp(http, step.given, this.adminOf(dep), keep);
  }

  private async takeOver(deploymentId: string, take: () => Promise<void>): Promise<void> {
    const { infrastructure } = this.deps.db;
    try {
      await take();
      await infrastructure.saveDeploymentInfo({ id: deploymentId, keepsOwnLogin: false });
    } catch (err) {
      if (err instanceof KeepsItsOwnLogin) await infrastructure.saveDeploymentInfo({ id: deploymentId, keepsOwnLogin: true, appAdminPassword: '' });
      throw err;
    }
  }

  private adapterOf(api: AppApi): AppAdapter {
    const adapter = this.deps.apis[api.adapter];
    if (!adapter) throw new CannotBeDone(`Koala has no way to reach the API "${api.adapter}" that this app's sign-in names`);
    return adapter;
  }

  private adminOf(dep: DeploymentMetadata): AppAdmin {
    return {
      ...(dep.appAdminPassword ? { password: this.plainSecret(dep.appAdminPassword) } : {}),
      ...(dep.appApiKey ? { apiKey: this.plainSecret(dep.appApiKey) } : {}),
    };
  }

  private keyOf(dep: DeploymentMetadata, adapter: AppAdapter): string {
    const { apiKey, password } = this.adminOf(dep);
    if (makesAccounts(adapter)) {
      if (!password) throw new CannotBeDone(`Koala is not the administrator of ${dep.name} yet; it becomes one when sign-in is set up in the app`);
      return password;
    }
    if (!apiKey) throw new CannotBeDone(`Koala holds no key to ${dep.name}'s API yet; it gets one when sign-in through root is set up in the app`);
    return apiKey;
  }

  private async heldApps(): Promise<AppHeld[]> {
    const apps: AppHeld[] = [];
    for (const dep of await this.deps.db.infrastructure.getDeployments()) {
      if (dep.status === 'destroying' || dep.keepsOwnLogin) continue;
      const spec = await this.specOf(dep);
      if (koalaSetsUp(spec)) apps.push({ id: dep.id, ownerId: dep.ownerId, gitappProjectId: dep.gitappProjectId, accounts: spec.accounts, dep, spec });
    }
    return apps;
  }

  revoked(event: AccessRevoked, run: AppRunners, kept?: () => void): Promise<void> {
    return this.accounts.revoked(event, run, kept);
  }

  admitted(person: PersonAdmitted, at: AppApiAt): Promise<void> {
    return this.accounts.admitted(person, at);
  }

  handOver(deploymentId: string, person: PersonAdmitted, run: AppRunners): Promise<AppSession> {
    return this.accounts.handOver(deploymentId, person, run);
  }

  carryOut(deploymentId: string, run: AppRunners): Promise<boolean> {
    return this.accounts.carryOut(deploymentId, run);
  }

  appsLeft(): Promise<string[]> {
    return this.accounts.appsLeft();
  }

  freeStuck(): Promise<void> {
    return this.accounts.freeStuck();
  }

  private async projectDeployment(ownerId: string, projectId: string): Promise<DeploymentMetadata> {
    const found = (await this.deps.db.infrastructure.getDeployments()).find((entry) =>
      entry.gitappProjectId === projectId && entry.ownerId === ownerId && builtInSignInOf(entry.appType)?.method === 'oidc');
    if (!found) throw new Error(`project ${projectId} has no deployment recorded for its owner, so sign-in cannot be set up for it`);
    return found;
  }

  async forProject(ownerId: string, projectId: string): Promise<ProjectSignInReady> {
    const dep = await this.projectDeployment(ownerId, projectId);
    if (deploymentSignInHosts(dep).length === 0) return { waiting: NO_ADDRESS_YET };
    const ensured = await this.ensure(dep.id);
    if (!ensured || 'waiting' in ensured) throw new Error(`${dep.name} has an address, yet no sign-in could be made for it`);
    return {
      secret: signInSecretOf(ensured.bundle),
      checksum: signInChecksumOf(ensured.bundle),
      commands: ensured.bundle.afterReady.map((step) => {
        if (step.kind !== 'exec') throw new Error(`${dep.name} is a project's app, whose releases set sign-in up only by commands in its container, yet its sign-in is set up through its API`);
        return step.command;
      }),
    };
  }

  async recordForProject(ownerId: string, projectId: string, state: AppliedSignInState): Promise<void> {
    await this.recordApplied((await this.projectDeployment(ownerId, projectId)).id, state);
  }

  async recordApplied(deploymentId: string, state: AppliedSignInState): Promise<void> {
    await this.deps.db.infrastructure.saveDeploymentInfo({
      id: deploymentId,
      signInStatus: state.status,
      signInReason: state.status === 'failed' ? state.error : state.status === 'waiting' ? state.why : '',
      signInAppliedAt: new Date().toISOString(),
    });
    if (state.status === 'applied') await this.accounts.setUpAgain(deploymentId);
  }

  async revoke(deploymentId: string): Promise<void> {
    await this.deps.clients.revokeForDeployment(deploymentId);
    await this.accounts.forget(deploymentId);
    const dep = (await this.deps.db.infrastructure.getDeployments()).find((entry) => entry.id === deploymentId);
    if (dep && (dep.ssoClientId || dep.ssoClientSecret)) {
      await this.deps.db.infrastructure.saveDeploymentInfo({
        id: dep.id,
        ssoClientId: '',
        ssoClientSecret: '',
      });
    }
  }
}
