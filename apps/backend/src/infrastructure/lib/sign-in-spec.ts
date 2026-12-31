import { NEXTCLOUD_IMAGE } from 'cdktf-infra/nextcloud-images';
import { ODOO_IMAGE } from 'cdktf-infra/odoo-database';
import { NEXTCLOUD_OCC,NEXTCLOUD_PROVIDER, NEXTCLOUD_SIGN_IN_SET_UP } from './nextcloud-set-up.js';

export type SignInValueKey =
  | 'KOALA_OIDC_ISSUER'
  | 'KOALA_OIDC_DISCOVERY_URL'
  | 'KOALA_OIDC_CLIENT_ID'
  | 'KOALA_OIDC_CLIENT_SECRET'
  | 'KOALA_OIDC_SCOPES'
  | 'KOALA_OIDC_REDIRECT_URI'
  | 'KOALA_APP_URL'
  | 'KOALA_APP_HOSTS'
  | 'KOALA_OWNER_SUB'
  | 'KOALA_OWNER_EMAIL'
  | 'KOALA_OWNER_NAME';

export type SignInValues = Readonly<Record<SignInValueKey, string>>;

export type DeliveryFileFormat = 'json' | 'yaml' | 'xml' | 'text';

export type Delivery =
  | { kind: 'env'; map: Readonly<Record<string, SignInValueKey | { value: string }>> }
  | { kind: 'file'; path: string; format: DeliveryFileFormat; template: string; mode: 'mount' | 'seed' }
  | { kind: 'exec'; container: string; command: readonly string[] }
  | { kind: 'api' };

export interface AppApi {
  adapter: string;
  service: string;
  port: number;
}

export interface OidcNeeds {
  redirectPaths: readonly string[];
  pkce: 'S256' | { unsupported: string };
  tokenAuth: 'client_secret_basic' | 'client_secret_post';
  scopes: readonly string[];
  plugin?: string | undefined;
}

export interface AppRoles {
  claim: string;
  normal: string;
  admin: string;
  values: Readonly<Record<string, string | readonly string[]>>;
}

export interface AccountCommand {
  container: string;
  command: readonly string[];
}

export interface BackChannelLogout {
  backChannelPath: string;
  tokens?: AccountCommand | undefined;
}

export interface AppAccounts {
  endSessions: AccountCommand | BackChannelLogout | 'api' | 'edge';
  disable: AccountCommand | 'api' | 'none';
  admit: 'api' | 'at-sign-in' | 'at-hand-over';
  removeForGood: AccountCommand | 'api' | 'none';
}

export const isAccountCommand = (step: AppAccounts['endSessions'] | AppAccounts['disable'] | AppAccounts['removeForGood']): step is AccountCommand =>
  typeof step === 'object' && 'command' in step;

export const sessionCommandOf = (endSessions: AppAccounts['endSessions']): AccountCommand | undefined => {
  if (isAccountCommand(endSessions)) return endSessions;
  return typeof endSessions === 'object' ? endSessions.tokens : undefined;
};

export const reachesAppApi = (signIn: { delivery: readonly Delivery[]; accounts?: AppAccounts | undefined }): boolean =>
  signIn.delivery.some((step) => step.kind === 'api')
  || (signIn.accounts !== undefined && [signIn.accounts.endSessions, signIn.accounts.disable, signIn.accounts.admit, signIn.accounts.removeForGood].includes('api'));

export interface LogoutConfig {
  frontChannelPath?: string | undefined;
  postLogoutPath?: string | undefined;
}

export type AppSignIn =
  | { method: 'oidc'; oidc: OidcNeeds; delivery: readonly Delivery[]; appRoles: AppRoles; accounts: AppAccounts; api?: AppApi | undefined; logout?: LogoutConfig | undefined; moduleScript?: string | undefined; image?: string | undefined; addressInConfig: boolean }
  | { method: 'account'; delivery: readonly Delivery[]; appRoles: AppRoles; accounts: AppAccounts; api: AppApi; note: string; addressInConfig: boolean }
  | { method: 'own-login'; why: string }
  | { method: 'edge-only' }
  | { method: 'not-http' };

export interface AfterReadyExecStep {
  kind: 'exec';
  container: string;
  command: readonly string[];
}

export interface AppApiSetUp {
  issuer: string;
  clientId: string;
  clientSecret: string;
  roleClaim: string;
}

export interface AfterReadyApiStep {
  kind: 'api';
  api: AppApi;
  given?: AppApiSetUp | undefined;
}

export type AfterReadyStep = AfterReadyExecStep | AfterReadyApiStep;

export interface PodContribution {
  secretData: Record<string, string>;
  env: Array<{ name: string; secretKey?: string | undefined; value?: string | undefined }>;
  mounts: Array<{ secretKey: string; path: string; mode: 'mount' | 'seed' }>;
  afterReady: AfterReadyStep[];
}

export interface SignInBundle extends PodContribution {
  secretName: string;
  image?: string | undefined;
}

export type SignInKoalaSetsUp = Extract<AppSignIn, { method: 'oidc' | 'account' }>;

export const koalaSetsUp = (signIn: AppSignIn | undefined): signIn is SignInKoalaSetsUp => signIn?.method === 'oidc' || signIn?.method === 'account';

export const EDGE_APP_CALLBACK_PATH = '/.koala/auth/callback';
export const EDGE_APP_START_PATH = '/.koala/auth/start';

export type SignInClient = Pick<OidcNeeds, 'redirectPaths' | 'tokenAuth' | 'scopes'>;

export function signInClientOf(signIn: AppSignIn | undefined): SignInClient | undefined {
  if (signIn?.method === 'account') return { redirectPaths: [EDGE_APP_CALLBACK_PATH], tokenAuth: 'client_secret_basic', scopes: [] };
  return signIn?.method === 'oidc' ? signIn.oidc : undefined;
}

export interface SignInDelivery<K extends Delivery['kind']> {
  kind: K;
  render(step: Extract<Delivery, { kind: K }>, values: SignInValues, index: number, signIn: SignInKoalaSetsUp): PodContribution;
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
  'KOALA_APP_HOSTS',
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
  render(step) {
    if (step.command.length === 0) throw new Error(`the exec sign-in step for container "${step.container}" names no command`);
    return {
      secretData: {},
      env: [],
      mounts: [],
      afterReady: [{ kind: 'exec', container: step.container, command: [...step.command] }],
    };
  },
};

export const apiDeliveryAdapter: SignInDelivery<'api'> = {
  kind: 'api',
  render(_step, values, _index, signIn) {
    if (!signIn.api) throw new Error('a sign-in set up through the app\'s own API names no API');
    return {
      secretData: {},
      env: [],
      mounts: [],
      afterReady: [{
        kind: 'api',
        api: signIn.api,
        ...(signIn.method === 'oidc' ? { given: { issuer: values.KOALA_OIDC_ISSUER, clientId: values.KOALA_OIDC_CLIENT_ID, clientSecret: values.KOALA_OIDC_CLIENT_SECRET, roleClaim: signIn.appRoles.claim } } : {}),
      }],
    };
  },
};

export type DeliveryRegistry = Readonly<Record<string, SignInDelivery<Delivery['kind']>>>;

export const DEFAULT_DELIVERY_REGISTRY: DeliveryRegistry = {
  env: envDeliveryAdapter as SignInDelivery<Delivery['kind']>,
  file: fileDeliveryAdapter as SignInDelivery<Delivery['kind']>,
  exec: execDeliveryAdapter as SignInDelivery<Delivery['kind']>,
  api: apiDeliveryAdapter as SignInDelivery<Delivery['kind']>,
};

export function renderSignInBundle(
  appType: string,
  signIn: AppSignIn,
  values: SignInValues,
  registry: DeliveryRegistry = DEFAULT_DELIVERY_REGISTRY,
): SignInBundle {
  if (!koalaSetsUp(signIn)) throw new Error(`Koala sets no sign-in up in ${appType}`);
  const secretName = `${appType.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}-sign-in`;
  const secretData: Record<string, string> = {};
  const env: PodContribution['env'] = [];
  const mounts: PodContribution['mounts'] = [];
  const afterReady: AfterReadyStep[] = [];
  signIn.delivery.forEach((step, index) => {
    const adapter = registry[step.kind];
    if (!adapter) throw new Error(`no sign-in delivery adapter for kind "${step.kind}"`);
    const part = adapter.render(step as never, values, index, signIn);
    Object.assign(secretData, part.secretData);
    env.push(...part.env);
    mounts.push(...part.mounts);
    afterReady.push(...part.afterReady);
  });
  return { secretName, secretData, env, mounts, afterReady, ...(signIn.method === 'oidc' && signIn.image ? { image: signIn.image } : {}) };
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
    { kind: 'exec', container: 'odoo', command: ['koala-sign-in-setup'] },
  ],
  appRoles: { claim: 'koala_role', normal: 'user', admin: 'admin', values: { user: 'user', admin: 'admin' } },
  accounts: {
    endSessions: { container: 'odoo', command: ['koala-account', 'end-sessions'] },
    disable: { container: 'odoo', command: ['koala-account', 'disable'] },
    admit: 'at-sign-in',
    removeForGood: 'none',
  },
  image: ODOO_IMAGE,
  addressInConfig: true,
};

const AUDIOBOOKSHELF_SIGN_IN: AppSignIn = {
  method: 'oidc',
  oidc: {
    redirectPaths: ['/auth/openid/callback', '/auth/openid/mobile-redirect'],
    pkce: 'S256',
    tokenAuth: 'client_secret_basic',
    scopes: ['openid', 'profile', 'email'],
  },
  delivery: [{ kind: 'api' }],
  appRoles: { claim: 'groups', normal: 'user', admin: 'admin', values: { guest: ['guest'], user: ['user'], admin: ['admin'] } },
  accounts: { endSessions: 'api', disable: 'api', admit: 'api', removeForGood: 'api' },
  api: { adapter: 'audiobookshelf', service: 'audiobookshelf', port: 80 },
  addressInConfig: false,
};

const IMMICH_SIGN_IN: AppSignIn = {
  method: 'oidc',
  oidc: {
    redirectPaths: ['/auth/login'],
    pkce: 'S256',
    tokenAuth: 'client_secret_basic',
    scopes: ['openid', 'email', 'profile'],
  },
  delivery: [{ kind: 'api' }],
  appRoles: { claim: 'immich_role', normal: 'user', admin: 'admin', values: { user: 'user', admin: 'admin' } },
  accounts: { endSessions: { backChannelPath: '/api/oauth/backchannel-logout' }, disable: 'none', admit: 'at-sign-in', removeForGood: 'api' },
  api: { adapter: 'immich', service: 'immich', port: 2283 },
  moduleScript: '/service-worker.js',
  addressInConfig: false,
};

const NAVIDROME_SIGN_IN: AppSignIn = {
  method: 'account',
  delivery: [
    {
      kind: 'env',
      map: {
        ND_AUTHREQUESTLIMIT: { value: '100' },
        ND_UIWELCOMEMESSAGE: { value: `<a href="${EDGE_APP_START_PATH}">Sign in with Koala</a>` },
      },
    },
    { kind: 'api' },
  ],
  appRoles: { claim: 'koala_role', normal: 'user', admin: 'admin', values: { user: 'user', admin: 'admin' } },
  accounts: { endSessions: 'api', disable: 'api', admit: 'at-hand-over', removeForGood: 'api' },
  api: { adapter: 'navidrome', service: 'navidrome', port: 4533 },
  note: 'Music apps on a phone cannot sign in to it. Updating a Navidrome older than 0.66 changes its library database for good, and an older version cannot open it afterwards, so copy its data first.',
  addressInConfig: false,
};

const NEXTCLOUD_SIGN_IN: AppSignIn = {
  method: 'oidc',
  oidc: {
    redirectPaths: ['/apps/user_oidc/code'],
    pkce: 'S256',
    tokenAuth: 'client_secret_post',
    scopes: ['openid', 'email', 'profile'],
  },
  delivery: [
    {
      kind: 'env',
      map: {
        KOALA_OIDC_ISSUER: 'KOALA_OIDC_ISSUER',
        KOALA_OIDC_DISCOVERY_URL: 'KOALA_OIDC_DISCOVERY_URL',
        KOALA_OIDC_CLIENT_ID: 'KOALA_OIDC_CLIENT_ID',
        KOALA_OIDC_CLIENT_SECRET: 'KOALA_OIDC_CLIENT_SECRET',
        KOALA_APP_URL: 'KOALA_APP_URL',
        KOALA_APP_HOSTS: 'KOALA_APP_HOSTS',
      },
    },
    { kind: 'exec', container: 'nextcloud', command: ['sh', '-c', NEXTCLOUD_SIGN_IN_SET_UP] },
  ],
  appRoles: { claim: 'groups', normal: 'user', admin: 'admin', values: { user: [], admin: ['admin'] } },
  accounts: {
    endSessions: {
      backChannelPath: `/index.php/apps/user_oidc/backchannel-logout/${NEXTCLOUD_PROVIDER}`,
      tokens: { container: 'nextcloud', command: [...NEXTCLOUD_OCC, 'user:auth-tokens:delete', '--last-used-before=9999-12-31'] },
    },
    disable: 'none',
    admit: 'at-sign-in',
    removeForGood: { container: 'nextcloud', command: [...NEXTCLOUD_OCC, 'user:delete'] },
  },
  image: NEXTCLOUD_IMAGE,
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
  nextcloud: NEXTCLOUD_SIGN_IN,
  openwebui: OWN_LOGIN_TODO('Open WebUI'),
  immich: IMMICH_SIGN_IN,
  audiobookshelf: AUDIOBOOKSHELF_SIGN_IN,
  kavita: OWN_LOGIN_TODO('Kavita'),
  papra: OWN_LOGIN_TODO('Papra'),
  homeassistant: OWN_LOGIN_TODO('Home Assistant'),
  jellyfin: OWN_LOGIN_NO_OIDC('Jellyfin'),
  navidrome: NAVIDROME_SIGN_IN,
  plex: OWN_LOGIN_NO_OIDC('Plex'),
  hermes: OWN_LOGIN_NO_OIDC('Hermes'),
  vllm: { method: 'edge-only' },
  tabbyapi: { method: 'edge-only' },
  radiance: { method: 'edge-only' },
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

export function appRolesOf(appType: string | undefined): AppRoles | undefined {
  const row = builtInSignInOf(appType);
  return koalaSetsUp(row) ? row.appRoles : undefined;
}

export const appRoleClaimNames = (): string[] =>
  [...new Set(Object.values(BUILT_IN_APP_SIGN_IN).flatMap((row) => (koalaSetsUp(row) ? [row.appRoles.claim] : [])))];

export function appRoleClaims(appType: string | undefined, as: string): Readonly<Record<string, string | readonly string[]>> | undefined {
  const roles = appRolesOf(appType);
  const value = roles && Object.hasOwn(roles.values, as) ? roles.values[as] : undefined;
  return roles && value !== undefined ? { [roles.claim]: value } : undefined;
}

const APP_PATH = /^\/(?!\/)[^?#\s]*$/;

export const isAppPath = (path: string): boolean => APP_PATH.test(path);

export function backChannelPathOf(signIn: AppSignIn | undefined): string | undefined {
  const ends = signIn?.method === 'oidc' ? signIn.accounts?.endSessions : undefined;
  return typeof ends === 'object' && 'backChannelPath' in ends ? ends.backChannelPath : undefined;
}

export const moduleScriptOf = (signIn: AppSignIn | undefined): string | undefined => (signIn?.method === 'oidc' ? signIn.moduleScript : undefined);

const apiProblems = (api: AppApi | undefined): string[] =>
  api && (!api.service || !Number.isInteger(api.port) || api.port <= 0) ? ['the app\'s API must name its Service and a port'] : [];

const roleProblems = (roles: AppRoles): string[] => [
  ...(RESERVED_OIDC_CLAIMS.has(roles.claim) ? [`the role claim "${roles.claim}" is reserved and cannot be overridden`] : []),
  ...([['normal', roles.normal], ['admin', roles.admin]] as const).filter(([, role]) => !Object.hasOwn(roles.values, role)).map(([kind, role]) => `the ${kind} role "${role}" has no value for its claim`),
];

export function validateAppSignIn(signIn: AppSignIn, options: { builtIn: boolean }): string[] {
  const problems: string[] = [];
  if (signIn.method === 'account') {
    return [
      ...(options.builtIn ? [] : ['custom app specs cannot have Koala make accounts in an app']),
      ...apiProblems(signIn.api),
      ...(signIn.accounts.admit === 'at-hand-over' ? [] : ['an app Koala makes accounts in lets people in as Koala hands them over (admit: at-hand-over)']),
      ...roleProblems(signIn.appRoles),
    ];
  }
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
    if (signIn.accounts && (sessionCommandOf(signIn.accounts.endSessions) || isAccountCommand(signIn.accounts.disable) || isAccountCommand(signIn.accounts.removeForGood))) {
      problems.push('custom app specs cannot run commands to end sessions or disable accounts');
    }
    if (signIn.moduleScript !== undefined) problems.push('custom app specs cannot open a script of the app to everyone');
    if (reachesAppApi(signIn) || signIn.api) problems.push('custom app specs cannot reach an app through its own API');
  }
  if (reachesAppApi(signIn) && !signIn.api) problems.push('a sign-in that sets up or reaches accounts through the app\'s own API must name that API (api)');
  problems.push(...apiProblems(signIn.api));
  if (signIn.accounts?.admit === 'at-hand-over') problems.push('only an app Koala makes accounts in lets people in as Koala hands them over');
  if (!signIn.accounts) problems.push('oidc sign-in must say how a person\'s sessions end and how their account is disabled (accounts)');
  const backChannelPath = backChannelPathOf(signIn);
  if (backChannelPath !== undefined && !isAppPath(backChannelPath)) {
    problems.push(`the back-channel logout path "${backChannelPath}" must be a path of the app itself, starting with one "/"`);
  }
  if (signIn.moduleScript !== undefined && !(isAppPath(signIn.moduleScript) && signIn.moduleScript.endsWith('.js'))) {
    problems.push(`the script "${signIn.moduleScript}" a browser asks for without cookies must be one .js file of the app itself, starting with one "/"`);
  }
  return [...problems, ...roleProblems(signIn.appRoles)];
}

export interface SignInSummary {
  mode: 'oidc' | 'account' | 'edge-only' | 'app-own' | 'none';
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
  if (signIn.method === 'account') {
    return {
      mode: 'account',
      label: 'Koala signs people in',
      description: `Koala makes an account in this app for each person who may use it and signs them in to it once they have signed in to Koala. ${signIn.note}`,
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
