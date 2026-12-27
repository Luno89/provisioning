import { createHash } from 'node:crypto';
import { decryptValue, looksEncrypted, REVOKED_SAID, type AccessRevoked, type Claim, type Database, type DeploymentMetadata, type SecretKey } from '../../platform/index.js';
import { accountWorkFor, admissionsFor, type AccountWork, type AppApiWork, type AppWithAccounts } from '../lib/app-accounts.js';
import {
  backChannelPathOf, builtInSignInOf, renderSignInBundle, validateAppSignIn,
  type AfterReadyApiStep, type AppApi, type AppSignIn as AppSignInSpec, type SignInBundle, type SignInValues,
} from '../../infrastructure/index.js';
import { deploymentPublicHosts } from '../lib/edge-auth.js';
import { OIDC_PATH } from '../lib/oidc.js';
import type { AccountReach, AppAdmin, AppApiAdapter, AppHttp, AppPerson } from './app-apis.js';
import type { AppOAuthClients } from './AppOAuthClients.js';

export interface AppSignInDeps {
  db: Pick<Database, 'infrastructure' | 'accounts'>;
  clients: Pick<AppOAuthClients, 'create' | 'updateHosts' | 'revokeForDeployment'>;
  rootUrl: string;
  dataKey: SecretKey;
  apis: Readonly<Record<string, AppApiAdapter>>;
}

export type AppApiAt = (dep: DeploymentMetadata, api: AppApi) => Promise<AppHttp>;

export interface AppRunners {
  exec: AppExec;
  at: AppApiAt;
}

export interface AfterReadyRunners {
  exec: (container: string, command: readonly string[]) => Promise<void>;
  at: (api: AppApi) => Promise<AppHttp>;
}

type OidcSpec = Extract<AppSignInSpec, { method: 'oidc' }>;

interface AppHeld extends AppWithAccounts {
  dep: DeploymentMetadata;
  spec: OidcSpec;
}

const ACCOUNT_REACH: Readonly<Record<AppApiWork, { method: 'endSessions' | 'disable' | 'removeForGood'; failed: string; doing: string }>> = {
  'end-sessions': { method: 'endSessions', failed: 'sessions could not be ended', doing: 'end sessions' },
  disable: { method: 'disable', failed: 'account could not be disabled', doing: 'disable an account' },
  'remove-for-good': { method: 'removeForGood', failed: 'account could not be removed', doing: 'remove an account' },
};

export type ProjectSignInReady =
  | { secret: Record<string, unknown>; checksum: string; commands: readonly (readonly string[])[] }
  | { waiting: string };

export type AppExec = (dep: DeploymentMetadata, container: string, command: readonly string[]) => Promise<void>;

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
  spec: Extract<AppSignInSpec, { method: 'oidc' }>;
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

export async function appSignInSpecOf(db: Pick<Database, 'infrastructure'>, appType: string | undefined): Promise<AppSignInSpec | undefined> {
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
  constructor(private readonly deps: AppSignInDeps) {}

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
    if (!spec || spec.method !== 'oidc') return undefined;

    const hosts = deploymentSignInHosts(dep);
    if (hosts.length === 0) return { waiting: APP_NO_ADDRESS_YET };

    const owner = dep.ownerId ? await this.deps.db.accounts.getUserById(dep.ownerId) : undefined;
    if (!owner) throw new Error(`deployment ${dep.name} has no owner account for OIDC sign-in`);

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
        name: `${dep.name} sign-in`,
        appType: dep.appType,
        hosts,
        ...about,
      });
      clientId = registered.clientId;
      clientSecret = registered.clientSecret;
      created = true;
      await this.deps.db.infrastructure.saveDeploymentInfo({
        id: dep.id,
        ssoMode: 'oidc',
        ssoClientId: clientId,
        ssoClientSecret: clientSecret,
      });
    }

    const issuer = `${this.deps.rootUrl.replace(/\/+$/, '')}${OIDC_PATH}`;
    const appUrl = hosts[0]!;
    const redirectUri = `${appUrl}${spec.oidc.redirectPaths[0]}`;
    const values: SignInValues = {
      KOALA_OIDC_ISSUER: issuer,
      KOALA_OIDC_DISCOVERY_URL: `${issuer}/.well-known/openid-configuration`,
      KOALA_OIDC_CLIENT_ID: clientId,
      KOALA_OIDC_CLIENT_SECRET: clientSecret,
      KOALA_OIDC_SCOPES: spec.oidc.scopes.join(' '),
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
    await this.adapterOf(step.api).setUp(await run.at(step.api), step.given, this.adminOf(dep), keep);
  }

  private adapterOf(api: AppApi): AppApiAdapter {
    const adapter = this.deps.apis[api.adapter];
    if (!adapter) throw new Error(`Koala has no way to reach the API "${api.adapter}" that this app's sign-in names`);
    return adapter;
  }

  private adminOf(dep: DeploymentMetadata): AppAdmin {
    return {
      ...(dep.appAdminPassword ? { password: this.plainSecret(dep.appAdminPassword) } : {}),
      ...(dep.appApiKey ? { apiKey: this.plainSecret(dep.appApiKey) } : {}),
    };
  }

  private apiKeyOf(app: AppHeld): string {
    const { apiKey } = this.adminOf(app.dep);
    if (!apiKey) throw new Error(`Koala holds no key to ${app.dep.name}'s API yet; it gets one when sign-in through root is set up in the app`);
    return apiKey;
  }

  private async heldApps(): Promise<AppHeld[]> {
    const apps: AppHeld[] = [];
    for (const dep of await this.deps.db.infrastructure.getDeployments()) {
      if (dep.status === 'destroying') continue;
      const spec = await this.specOf(dep);
      if (spec?.method === 'oidc') apps.push({ id: dep.id, ownerId: dep.ownerId, gitappProjectId: dep.gitappProjectId, accounts: spec.accounts, dep, spec });
    }
    return apps;
  }

  private async personOf(personId: string): Promise<AppPerson> {
    const user = await this.deps.db.accounts.getUserById(personId);
    return user ? { sub: user.id, email: user.email } : { sub: personId };
  }

  private async knownEmails(): Promise<string[]> {
    return (await this.deps.db.accounts.getUsers()).map((user) => user.email);
  }

  private reachOf(app: AppHeld, api: AppApi, work: AppApiWork): AccountReach {
    const reach = this.adapterOf(api)[ACCOUNT_REACH[work].method];
    if (!reach) throw new Error(`${app.dep.name}'s sign-in says Koala can ${ACCOUNT_REACH[work].doing} through its API, yet Koala has no way to do that there`);
    return reach;
  }

  private async work(app: AppHeld, work: AccountWork, run: AppRunners, person: AppPerson): Promise<void> {
    if ('command' in work) return run.exec(app.dep, work.container, work.command);
    if (!app.spec.api) throw new Error(`${app.dep.name}'s sign-in reaches accounts through its API, yet names none`);
    const reach = this.reachOf(app, app.spec.api, work.api);
    await reach(await run.at(app.dep, app.spec.api), this.apiKeyOf(app), person, await this.knownEmails());
  }

  async revoked(event: AccessRevoked, run: AppRunners): Promise<void> {
    const apps = await this.heldApps();
    const person = await this.personOf(event.personId);
    const failed: string[] = [];
    for (const work of accountWorkFor(event, apps)) {
      const app = apps.find((entry) => entry.id === work.deploymentId)!;
      await this.work(app, work, run, person).catch(async (err: unknown) => {
        failed.push(`${app.dep.name}: ${(err as Error).message}`);
        const who = person.email ?? event.personId;
        const what = 'command' in work ? 'account could not be reached' : ACCOUNT_REACH[work.api].failed;
        await this.recordApplied(app.id, { status: 'failed', error: `${who}'s ${what} in ${app.dep.name}: ${(err as Error).message}` });
      });
    }
    if (failed.length > 0) throw new Error(`${REVOKED_SAID[event.because]}, yet their accounts could not be reached in every app: ${failed.join('; ')}`);
  }

  async admitted(person: { sub: string; claims: readonly Claim[] }, at: AppApiAt): Promise<void> {
    const apps = await this.heldApps();
    const admissions = admissionsFor(person, apps, (app) => apps.find((entry) => entry.id === app.id)!.spec.appRoles.admin);
    if (admissions.length === 0) return;
    const who = await this.personOf(person.sub);
    for (const admission of admissions) {
      const app = apps.find((entry) => entry.id === admission.deploymentId)!;
      try {
        const role = app.spec.appRoles.values[admission.as];
        if (role === undefined || !app.spec.api) throw new Error(`the role "${admission.as}" is not one of ${app.dep.name}'s roles`);
        const admit = this.adapterOf(app.spec.api).admit;
        if (!admit) throw new Error(`${app.dep.name}'s sign-in says Koala lets people back in through its API, yet Koala has no way to do that there`);
        await admit(await at(app.dep, app.spec.api), this.apiKeyOf(app), who, await this.knownEmails(), role);
      } catch (err) {
        await this.recordApplied(app.id, { status: 'failed', error: `${who.email ?? person.sub} could not be let back into ${app.dep.name}: ${(err as Error).message}` });
      }
    }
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
  }

  async revoke(deploymentId: string): Promise<void> {
    await this.deps.clients.revokeForDeployment(deploymentId);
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
