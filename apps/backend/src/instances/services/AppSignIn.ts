import { decryptValue, looksEncrypted, type Database, type DeploymentMetadata, type SecretKey } from '../../platform/index.js';
import {
  builtInSignInOf, renderSignInBundle, validateAppSignIn,
  type AppSignIn as AppSignInSpec, type SignInBundle, type SignInValues,
} from '../../infrastructure/index.js';
import { deploymentPublicHosts } from '../lib/edge-auth.js';
import { OIDC_PATH } from '../lib/oidc.js';
import type { AppOAuthClients } from './AppOAuthClients.js';

export interface AppSignInDeps {
  db: Pick<Database, 'infrastructure' | 'accounts'>;
  clients: Pick<AppOAuthClients, 'create' | 'updateHosts' | 'revokeForDeployment'>;
  rootUrl: string;
  dataKey: SecretKey;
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

export interface AppliedSignInState {
  status: 'applied' | 'failed';
  error?: string | undefined;
  at?: string | undefined;
}

function originOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return new URL(raw).origin;
  } catch {
    return undefined;
  }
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

export class AppSignIn {
  constructor(private readonly deps: AppSignInDeps) {}

  private async specOf(dep: DeploymentMetadata): Promise<AppSignInSpec | undefined> {
    if (!dep.appType) return undefined;
    const stored = (await this.deps.db.infrastructure.getAppSpecs()).find((spec) => spec.id === dep.appType);
    if (stored?.signIn) {
      const builtIn = builtInSignInOf(dep.appType) !== undefined;
      const problems = validateAppSignIn(stored.signIn, { builtIn });
      if (problems.length > 0) throw new Error(`invalid sign-in spec for ${dep.appType}: ${problems.join('; ')}`);
      return stored.signIn;
    }
    return builtInSignInOf(dep.appType);
  }

  private plainSecret(raw: string): string {
    return looksEncrypted(raw) ? decryptValue(raw, this.deps.dataKey) : raw;
  }

  async ensure(deploymentId: string): Promise<EnsuredAppSignIn | undefined> {
    const dep = (await this.deps.db.infrastructure.getDeployments()).find((entry) => entry.id === deploymentId);
    if (!dep || !dep.appType) return undefined;
    const spec = await this.specOf(dep);
    if (!spec || spec.method !== 'oidc') return undefined;

    const hosts = deploymentSignInHosts(dep);
    if (hosts.length === 0) return undefined;

    const owner = dep.ownerId ? await this.deps.db.accounts.getUserById(dep.ownerId) : undefined;
    if (!owner) throw new Error(`deployment ${dep.name} has no owner account for OIDC sign-in`);

    let clientId = dep.ssoClientId;
    let clientSecret = dep.ssoClientSecret ? this.plainSecret(dep.ssoClientSecret) : undefined;
    let created = false;
    if (clientId && clientSecret) {
      await this.deps.clients.updateHosts(clientId, hosts);
    } else {
      const registered = await this.deps.clients.create({
        deploymentId: dep.id,
        kind: 'app-sso',
        name: `${dep.name} sign-in`,
        appType: dep.appType,
        hosts,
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
    return {
      synced: true,
      needsConfigSync: ensured.created || ensured.spec.addressInConfig,
      ensured,
    };
  }

  async applyAfterReady(
    bundle: SignInBundle,
    exec: (container: string, script: string) => Promise<void>,
  ): Promise<void> {
    for (const step of bundle.afterReady) {
      if (step.kind === 'exec') {
        const script = bundle.secretData[step.scriptSecretKey];
        if (!script) throw new Error(`missing sign-in exec script for key ${step.scriptSecretKey}`);
        await exec(step.container, script);
      }
    }
  }

  async recordApplied(deploymentId: string, state: AppliedSignInState): Promise<void> {
    await this.deps.db.infrastructure.saveDeploymentInfo({
      id: deploymentId,
      signInStatus: state.status,
      signInError: state.status === 'failed' ? (state.error ?? 'Sign-in setup failed') : '',
      signInAppliedAt: state.at ?? new Date().toISOString(),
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
