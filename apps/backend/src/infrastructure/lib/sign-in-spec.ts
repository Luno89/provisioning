import { ODOO_OIDC_ADDON_FILES, ODOO_OIDC_ADDON_NAME, ODOO_SIGN_IN_SETUP_SCRIPT } from '../../platform/lib/odoo-oidc-addon.js';

export type SignInValueKey =
  | 'KOALA_OIDC_ISSUER'
  | 'KOALA_OIDC_DISCOVERY_URL'
  | 'KOALA_OIDC_CLIENT_ID'
  | 'KOALA_OIDC_CLIENT_SECRET'
  | 'KOALA_OIDC_SCOPES'
  | 'KOALA_OIDC_REDIRECT_URI'
  | 'KOALA_APP_URL'
  | 'KOALA_OWNER_SUB'
  | 'KOALA_OWNER_EMAIL'
  | 'KOALA_OWNER_NAME';

export type SignInValues = Readonly<Record<SignInValueKey, string>>;

export type DeliveryFileFormat = 'json' | 'yaml' | 'xml' | 'text';

export type Delivery =
  | { kind: 'env'; map: Readonly<Record<string, SignInValueKey | { value: string }>> }
  | { kind: 'file'; path: string; format: DeliveryFileFormat; template: string; mode: 'mount' | 'seed' }
  | { kind: 'exec'; container: string; script: string };

export interface OidcNeeds {
  redirectPaths: readonly string[];
  pkce: 'S256' | { unsupported: string };
  tokenAuth: 'client_secret_basic' | 'client_secret_post';
  scopes: readonly string[];
  plugin?: string | undefined;
}

export type AdminBy =
  | { claims: Readonly<Record<string, string | readonly string[]>> }
  | { firstUser: true }
  | { setup: true };

export interface LogoutConfig {
  frontChannelPath?: string | undefined;
  backChannelPath?: string | undefined;
  postLogoutPath?: string | undefined;
}

export type AppSignIn =
  | { method: 'oidc'; oidc: OidcNeeds; delivery: readonly Delivery[]; admin: AdminBy; logout?: LogoutConfig | undefined; addressInConfig: boolean }
  | { method: 'own-login'; why: string }
  | { method: 'edge-only' }
  | { method: 'not-http' };

export interface AfterReadyExecStep {
  kind: 'exec';
  container: string;
  scriptSecretKey: string;
}

export type AfterReadyStep = AfterReadyExecStep;

export interface PodContribution {
  secretData: Record<string, string>;
  env: Array<{ name: string; secretKey?: string | undefined; value?: string | undefined }>;
  mounts: Array<{ secretKey: string; path: string; mode: 'mount' | 'seed' }>;
  afterReady: AfterReadyStep[];
}

export interface SignInBundle extends PodContribution {
  secretName: string;
}

export interface SignInDelivery<K extends Delivery['kind']> {
  kind: K;
  render(step: Extract<Delivery, { kind: K }>, values: SignInValues, index: number): PodContribution;
}

export const RESERVED_OIDC_CLAIMS: ReadonlySet<string> = new Set([
  'sub', 'iss', 'aud', 'exp', 'iat', 'nbf', 'jti', 'nonce', 'auth_time', 'at_hash', 'c_hash',
  'email', 'email_verified', 'name', 'preferred_username',
  'koala_claims', 'koala_owner', 'koala_instance', 'koala_deployment',
]);

const SECRET_KEYS: ReadonlySet<SignInValueKey> = new Set([
  'KOALA_OIDC_ISSUER',
  'KOALA_OIDC_DISCOVERY_URL',
  'KOALA_OIDC_CLIENT_ID',
  'KOALA_OIDC_CLIENT_SECRET',
  'KOALA_OIDC_SCOPES',
  'KOALA_OIDC_REDIRECT_URI',
  'KOALA_APP_URL',
  'KOALA_OWNER_SUB',
  'KOALA_OWNER_EMAIL',
  'KOALA_OWNER_NAME',
]);

const PLACEHOLDER = /\{\{(KOALA_[A-Z0-9_]+)\}\}/g;

function escapeValue(value: string, format: DeliveryFileFormat): string {
  if (format === 'json') return JSON.stringify(value).slice(1, -1);
  if (format === 'xml') {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }
  if (format === 'yaml') return JSON.stringify(value);
  return value;
}

function interpolateTemplate(template: string, values: SignInValues, format: DeliveryFileFormat): string {
  return template.replace(PLACEHOLDER, (_match, key: string) => {
    if (!SECRET_KEYS.has(key as SignInValueKey)) throw new Error(`unknown sign-in value ${key}`);
    return escapeValue(values[key as SignInValueKey], format);
  });
}

function safeSecretKey(prefix: string, raw: string, index: number): string {
  const clean = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'item';
  return `${prefix}-${index}-${clean}`;
}

export const envDeliveryAdapter: SignInDelivery<'env'> = {
  kind: 'env',
  render(step, values) {
    const secretData: Record<string, string> = {};
    const env: PodContribution['env'] = [];
    for (const [envName, source] of Object.entries(step.map)) {
      if (typeof source === 'string') {
        secretData[source] = values[source];
        env.push({ name: envName, secretKey: source });
      } else {
        env.push({ name: envName, value: source.value });
      }
    }
    return { secretData, env, mounts: [], afterReady: [] };
  },
};

export const fileDeliveryAdapter: SignInDelivery<'file'> = {
  kind: 'file',
  render(step, values, index) {
    const key = safeSecretKey('file', step.path.split('/').pop() ?? 'file', index);
    const content = interpolateTemplate(step.template, values, step.format);
    return {
      secretData: { [key]: content },
      env: [],
      mounts: [{ secretKey: key, path: step.path, mode: step.mode }],
      afterReady: [],
    };
  },
};

export const execDeliveryAdapter: SignInDelivery<'exec'> = {
  kind: 'exec',
  render(step, _values, index) {
    const key = safeSecretKey('exec', step.container, index);
    return {
      secretData: { [key]: step.script },
      env: [],
      mounts: [],
      afterReady: [{ kind: 'exec', container: step.container, scriptSecretKey: key }],
    };
  },
};

export type DeliveryRegistry = Readonly<Record<string, SignInDelivery<Delivery['kind']>>>;

export const DEFAULT_DELIVERY_REGISTRY: DeliveryRegistry = {
  env: envDeliveryAdapter as SignInDelivery<Delivery['kind']>,
  file: fileDeliveryAdapter as SignInDelivery<Delivery['kind']>,
  exec: execDeliveryAdapter as SignInDelivery<Delivery['kind']>,
};

export function renderSignInBundle(
  appType: string,
  signIn: AppSignIn,
  values: SignInValues,
  registry: DeliveryRegistry = DEFAULT_DELIVERY_REGISTRY,
): SignInBundle {
  if (signIn.method !== 'oidc') throw new Error(`${appType} does not use OIDC sign-in`);
  const secretName = `${appType.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}-sign-in`;
  const secretData: Record<string, string> = {};
  const env: PodContribution['env'] = [];
  const mounts: PodContribution['mounts'] = [];
  const afterReady: AfterReadyStep[] = [];
  signIn.delivery.forEach((step, index) => {
    const adapter = registry[step.kind];
    if (!adapter) throw new Error(`no sign-in delivery adapter for kind "${step.kind}"`);
    const part = adapter.render(step as never, values, index);
    Object.assign(secretData, part.secretData);
    env.push(...part.env);
    mounts.push(...part.mounts);
    afterReady.push(...part.afterReady);
  });
  return { secretName, secretData, env, mounts, afterReady };
}

const ODOO_ENV_MAP: Readonly<Record<string, SignInValueKey>> = {
  KOALA_OIDC_ISSUER: 'KOALA_OIDC_ISSUER',
  KOALA_OIDC_DISCOVERY_URL: 'KOALA_OIDC_DISCOVERY_URL',
  KOALA_OIDC_CLIENT_ID: 'KOALA_OIDC_CLIENT_ID',
  KOALA_OIDC_CLIENT_SECRET: 'KOALA_OIDC_CLIENT_SECRET',
  KOALA_OIDC_SCOPES: 'KOALA_OIDC_SCOPES',
  KOALA_OIDC_REDIRECT_URI: 'KOALA_OIDC_REDIRECT_URI',
  KOALA_APP_URL: 'KOALA_APP_URL',
  KOALA_OWNER_SUB: 'KOALA_OWNER_SUB',
  KOALA_OWNER_EMAIL: 'KOALA_OWNER_EMAIL',
  KOALA_OWNER_NAME: 'KOALA_OWNER_NAME',
};

const ODOO_ADDON_FILE_DELIVERIES: readonly Delivery[] = Object.entries(ODOO_OIDC_ADDON_FILES).map(([rel, content]) => ({
  kind: 'file',
  path: `/mnt/extra-addons/${ODOO_OIDC_ADDON_NAME}/${rel}`,
  format: 'text',
  template: content,
  mode: 'mount',
}));

const ODOO_SIGN_IN: AppSignIn = {
  method: 'oidc',
  oidc: {
    redirectPaths: ['/auth_oauth/signin'],
    pkce: 'S256',
    tokenAuth: 'client_secret_basic',
    scopes: ['openid', 'profile', 'email'],
  },
  delivery: [
    { kind: 'env', map: ODOO_ENV_MAP },
    ...ODOO_ADDON_FILE_DELIVERIES,
    { kind: 'exec', container: 'odoo', script: ODOO_SIGN_IN_SETUP_SCRIPT },
  ],
  admin: { setup: true },
  addressInConfig: true,
};

const OWN_LOGIN_TODO = (app: string): AppSignIn => ({
  method: 'own-login',
  why: `${app} keeps its own login behind Koala's edge check until its OIDC adapter lands.`,
});

const OWN_LOGIN_NO_OIDC = (app: string): AppSignIn => ({
  method: 'own-login',
  why: `${app} does not support OpenID Connect; it keeps its own login behind Koala's edge check.`,
});

export const BUILT_IN_APP_SIGN_IN: Readonly<Record<string, AppSignIn>> = {
  odoo: ODOO_SIGN_IN,
  'odoo-project': ODOO_SIGN_IN,
  wordpress: OWN_LOGIN_TODO('WordPress'),
  nextcloud: OWN_LOGIN_TODO('Nextcloud'),
  openwebui: OWN_LOGIN_TODO('Open WebUI'),
  minio: OWN_LOGIN_TODO('MinIO'),
  immich: OWN_LOGIN_TODO('Immich'),
  audiobookshelf: OWN_LOGIN_TODO('Audiobookshelf'),
  kavita: OWN_LOGIN_TODO('Kavita'),
  papra: OWN_LOGIN_TODO('Papra'),
  homeassistant: OWN_LOGIN_TODO('Home Assistant'),
  jellyfin: OWN_LOGIN_NO_OIDC('Jellyfin'),
  navidrome: OWN_LOGIN_NO_OIDC('Navidrome'),
  plex: OWN_LOGIN_NO_OIDC('Plex'),
  hermes: OWN_LOGIN_NO_OIDC('Hermes'),
  vllm: { method: 'edge-only' },
  tabbyapi: { method: 'edge-only' },
  searxng: { method: 'edge-only' },
  verdaccio: { method: 'edge-only' },
  crawl4ai: { method: 'edge-only' },
  prometheus: { method: 'edge-only' },
  traefik: { method: 'edge-only' },
  palworld: { method: 'not-http' },
  mariadb: { method: 'not-http' },
  postgres: { method: 'not-http' },
};

export function builtInSignInOf(appType: string | undefined): AppSignIn | undefined {
  return appType ? BUILT_IN_APP_SIGN_IN[appType] : undefined;
}

export function isBuiltInPkceExempt(appType: string | undefined): boolean {
  const row = builtInSignInOf(appType);
  return row?.method === 'oidc' && typeof row.oidc.pkce === 'object' && 'unsupported' in row.oidc.pkce;
}

export function ownerClaimsForAppType(appType: string | undefined): Readonly<Record<string, string | readonly string[]>> | undefined {
  const row = builtInSignInOf(appType);
  if (row?.method !== 'oidc' || !('claims' in row.admin)) return undefined;
  return row.admin.claims;
}

export function validateAppSignIn(signIn: AppSignIn, options: { builtIn: boolean }): string[] {
  const problems: string[] = [];
  if (signIn.method !== 'oidc') return problems;
  if (signIn.oidc.redirectPaths.length === 0) problems.push('oidc sign-in must list at least one redirectPath');
  for (const redirectPath of signIn.oidc.redirectPaths) {
    if (!redirectPath.startsWith('/')) problems.push(`redirectPath "${redirectPath}" must start with "/"`);
  }
  if (signIn.oidc.scopes.length === 0 || !signIn.oidc.scopes.includes('openid')) {
    problems.push('oidc sign-in scopes must include "openid"');
  }
  if (signIn.delivery.length === 0) problems.push('oidc sign-in must list at least one delivery step');
  if (!options.builtIn) {
    if (signIn.oidc.pkce !== 'S256') problems.push('custom app specs cannot exempt themselves from PKCE');
    if (signIn.oidc.tokenAuth !== 'client_secret_basic') problems.push('custom app specs must use client_secret_basic');
    for (const step of signIn.delivery) {
      if (step.kind === 'exec') problems.push('custom app specs cannot run exec sign-in steps');
    }
  }
  if ('claims' in signIn.admin) {
    for (const claim of Object.keys(signIn.admin.claims)) {
      if (RESERVED_OIDC_CLAIMS.has(claim)) problems.push(`owner claim "${claim}" is reserved and cannot be overridden`);
    }
  }
  return problems;
}

export interface SignInSummary {
  mode: 'oidc' | 'edge-only' | 'app-own' | 'none';
  label: string;
  description: string;
  automatic: boolean;
}

export function signInSummaryOf(appType: string | undefined, stored?: AppSignIn | undefined): SignInSummary {
  const signIn = stored ?? builtInSignInOf(appType);
  if (!signIn || signIn.method === 'own-login') {
    return {
      mode: 'app-own',
      label: 'Protected by Koala at the edge',
      description: signIn?.method === 'own-login'
        ? signIn.why
        : 'Koala requires sign-in before any request reaches this app; inside, the app uses its own login.',
      automatic: false,
    };
  }
  if (signIn.method === 'oidc') {
    return {
      mode: 'oidc',
      label: 'Single sign-on via Koala (OIDC)',
      description: 'Signs you in automatically through Koala root using OpenID Connect (PKCE + RS256).',
      automatic: true,
    };
  }
  if (signIn.method === 'edge-only') {
    return {
      mode: 'edge-only',
      label: 'Protected by Koala at the edge',
      description: 'No separate app login. Browsers use your Koala session; API callers authenticate with an OAuth Bearer token.',
      automatic: true,
    };
  }
  return {
    mode: 'none',
    label: 'Non-HTTP service',
    description: 'This service does not serve HTTP traffic through Koala\'s edge.',
    automatic: false,
  };
}
