import { describe, expect, it } from 'vitest';
import { NEXTCLOUD_IMAGE, USER_OIDC_IN_IMAGE } from 'cdktf-infra/nextcloud-images';
import { ODOO_IMAGE } from 'cdktf-infra/odoo-database';
import { BUILT_IN_SPECS, CONSTRUCT_BACKED_TYPES } from './app-spec.js';
import {
  appRoleClaims, appRolesOf, backChannelPathOf, BUILT_IN_APP_SIGN_IN, DEFAULT_DELIVERY_REGISTRY, isBuiltInPkceExempt, renderSignInBundle,
  signInClientOf, signInSummaryOf, validateAppSignIn, type AppSignIn, type SignInValues,
} from './sign-in-spec.js';
import { ACCOUNT_APP_SIGN_IN } from '../testing/account-app.js';

const VALUES: SignInValues = {
  KOALA_OIDC_ISSUER: 'https://root.example/oidc',
  KOALA_OIDC_DISCOVERY_URL: 'https://root.example/oidc/.well-known/openid-configuration',
  KOALA_OIDC_CLIENT_ID: 'app-sso-123',
  KOALA_OIDC_CLIENT_SECRET: 'sec"ret<with>\nnewline',
  KOALA_OIDC_SCOPES: 'openid profile email',
  KOALA_OIDC_REDIRECT_URI: 'https://shop.me.example/auth_oauth/signin',
  KOALA_APP_URL: 'https://shop.me.example',
  KOALA_APP_HOSTS: 'https://shop.me.example http://shop.localhost:8000',
  KOALA_OWNER_SUB: 'owner-1',
  KOALA_OWNER_EMAIL: 'owner@example.com',
  KOALA_OWNER_NAME: 'Owner',
};

describe('built-in app sign-in descriptions', () => {
  it('covers every built-in catalogue type and odoo-project with a valid row', () => {
    const expected = [...CONSTRUCT_BACKED_TYPES, ...BUILT_IN_SPECS.map((s) => s.id), 'odoo-project'];
    for (const id of expected) {
      const row = BUILT_IN_APP_SIGN_IN[id];
      expect(row, `missing signIn row for ${id}`).toBeDefined();
      expect(validateAppSignIn(row!, { builtIn: true }), `invalid signIn row for ${id}`).toEqual([]);
    }
  });

  it('requires PKCE S256 for Odoo and Odoo projects, with no PKCE exemption', () => {
    expect(BUILT_IN_APP_SIGN_IN.odoo).toMatchObject({ method: 'oidc', oidc: { pkce: 'S256', redirectPaths: ['/auth_oauth/signin'] } });
    expect(BUILT_IN_APP_SIGN_IN['odoo-project']).toMatchObject({ method: 'oidc', oidc: { pkce: 'S256', redirectPaths: ['/auth_oauth/signin'] } });
    expect(isBuiltInPkceExempt('odoo')).toBe(false);
    expect(isBuiltInPkceExempt('custom-app')).toBe(false);
  });

  it('names Odoo\'s normal role and its admin role, and the claim root sets to the role a person holds there', () => {
    expect(appRolesOf('odoo')).toEqual({ claim: 'koala_role', normal: 'user', admin: 'admin', values: { user: 'user', admin: 'admin' } });
    expect(appRolesOf('odoo-project')).toEqual(appRolesOf('odoo'));
    expect(appRoleClaims('odoo', 'admin')).toEqual({ koala_role: 'admin' });
    expect(appRoleClaims('odoo', 'user')).toEqual({ koala_role: 'user' });
    expect(appRoleClaims('odoo', 'owner-of-everything')).toBeUndefined();
  });

  it('has root add no role claim to an app with no OpenID sign-in, or one it does not know', () => {
    expect(appRolesOf('vllm')).toBeUndefined();
    expect(appRolesOf('wordpress')).toBeUndefined();
    expect(appRolesOf('custom-app')).toBeUndefined();
    expect(appRolesOf(undefined)).toBeUndefined();
    expect(appRoleClaims('vllm', 'admin')).toBeUndefined();
  });

  it('has Odoo end a person\'s sessions and disable their account by a command in its own container, the account kept', () => {
    const odoo = BUILT_IN_APP_SIGN_IN.odoo;
    expect(odoo).toMatchObject({ accounts: {
      endSessions: { container: 'odoo', command: ['koala-account', 'end-sessions'] },
      disable: { container: 'odoo', command: ['koala-account', 'disable'] },
    } });
    expect(BUILT_IN_APP_SIGN_IN['odoo-project']).toEqual(odoo);
  });

  it('signs Audiobookshelf in through root with its own OpenID Connect, made at first sign-in, its role from the group claim it reads at every sign-in', () => {
    const abs = BUILT_IN_APP_SIGN_IN.audiobookshelf as Extract<AppSignIn, { method: 'oidc' }>;
    expect(abs.method).toBe('oidc');
    expect(abs.oidc).toEqual({
      redirectPaths: ['/auth/openid/callback', '/auth/openid/mobile-redirect'],
      pkce: 'S256',
      tokenAuth: 'client_secret_basic',
      scopes: ['openid', 'profile', 'email'],
    });
    expect(appRolesOf('audiobookshelf')).toEqual({ claim: 'groups', normal: 'user', admin: 'admin', values: { guest: ['guest'], user: ['user'], admin: ['admin'] } });
    expect(appRoleClaims('audiobookshelf', 'user')).toEqual({ groups: ['user'] });
    expect(appRoleClaims('audiobookshelf', 'admin')).toEqual({ groups: ['admin'] });
    expect(appRoleClaims('audiobookshelf', 'guest')).toEqual({ groups: ['guest'] });
    expect(abs.api).toEqual({ adapter: 'audiobookshelf', service: 'audiobookshelf', port: 80 });
    expect(abs.delivery).toEqual([{ kind: 'api' }]);
    expect(abs.accounts).toEqual({ endSessions: 'api', disable: 'api', admit: 'api', removeForGood: 'api' });
    expect(abs.addressInConfig).toBe(false);
    expect(backChannelPathOf(abs)).toBeUndefined();
    expect(validateAppSignIn(abs, { builtIn: true })).toEqual([]);
  });

  it('has Odoo let someone back in by its own sign-in, which turns their account on again', () => {
    expect(BUILT_IN_APP_SIGN_IN.odoo).toMatchObject({ accounts: { admit: 'at-sign-in' } });
  });

  it('refuses a spec that sets up through an app\'s own API or ends sessions there without naming the API, and a custom spec that does either', () => {
    const abs = BUILT_IN_APP_SIGN_IN.audiobookshelf as Extract<AppSignIn, { method: 'oidc' }>;
    const { api: _api, ...unnamed } = abs;
    expect(validateAppSignIn(unnamed, { builtIn: true })).toContain('a sign-in that sets up or reaches accounts through the app\'s own API must name that API (api)');
    expect(validateAppSignIn({ ...abs, api: { adapter: 'audiobookshelf', service: '', port: 0 } }, { builtIn: true })).toContain('the app\'s API must name its Service and a port');
    expect(validateAppSignIn(abs, { builtIn: false })).toContain('custom app specs cannot reach an app through its own API');
  });

  it('has Immich sign people in through root, set up through its own API, its role from the immich_role claim at every sign-in', () => {
    expect(BUILT_IN_APP_SIGN_IN.immich).toEqual({
      method: 'oidc',
      oidc: { redirectPaths: ['/auth/login'], pkce: 'S256', tokenAuth: 'client_secret_basic', scopes: ['openid', 'email', 'profile'] },
      delivery: [{ kind: 'api' }],
      appRoles: { claim: 'immich_role', normal: 'user', admin: 'admin', values: { user: 'user', admin: 'admin' } },
      accounts: { endSessions: { backChannelPath: '/api/oauth/backchannel-logout' }, disable: 'none', admit: 'at-sign-in', removeForGood: 'api' },
      api: { adapter: 'immich', service: 'immich', port: 2283 },
      moduleScript: '/service-worker.js',
      addressInConfig: false,
    });
    expect(backChannelPathOf(BUILT_IN_APP_SIGN_IN.immich)).toBe('/api/oauth/backchannel-logout');
    expect(appRoleClaims('immich', 'admin')).toEqual({ immich_role: 'admin' });
    expect(appRoleClaims('immich', 'user')).toEqual({ immich_role: 'user' });
  });

  it('opens a script to everyone only for an app Koala ships, and only as one file of the app itself', () => {
    const immich = BUILT_IN_APP_SIGN_IN.immich as Extract<AppSignIn, { method: 'oidc' }>;
    expect(validateAppSignIn(immich, { builtIn: true })).toEqual([]);
    expect(validateAppSignIn(immich, { builtIn: false })).toContain('custom app specs cannot open a script of the app to everyone');
    for (const moduleScript of ['service-worker.js', '//elsewhere.example/a.js', '/a.js?x=1', '/api/assets', '/']) {
      expect(validateAppSignIn({ ...immich, moduleScript }, { builtIn: true }), moduleScript).toEqual([`the script "${moduleScript}" a browser asks for without cookies must be one .js file of the app itself, starting with one "/"`]);
    }
  });

  it('has Nextcloud sign people in through root by its pinned user_oidc app, set up by occ in its own container with the client\'s secret read from the pod by reference', () => {
    const cloud = BUILT_IN_APP_SIGN_IN.nextcloud as Extract<AppSignIn, { method: 'oidc' }>;
    expect(cloud).toMatchObject({
      method: 'oidc',
      oidc: { redirectPaths: ['/apps/user_oidc/code'], pkce: 'S256', tokenAuth: 'client_secret_post', scopes: ['openid', 'email', 'profile'] },
      addressInConfig: true,
    });
    const [env, setUp, ...rest] = cloud.delivery;
    expect(rest).toEqual([]);
    expect(env).toMatchObject({ kind: 'env', map: { KOALA_OIDC_CLIENT_SECRET: 'KOALA_OIDC_CLIENT_SECRET' } });
    expect(setUp).toMatchObject({ kind: 'exec', container: 'nextcloud' });
    const script = setUp?.kind === 'exec' ? setUp.command.join(' ') : '';
    expect(script).toContain(USER_OIDC_IN_IMAGE);
    expect(script).not.toMatch(/curl|wget|github|https?:\/\/[a-z]/);
    expect(script).toContain('--clientsecret-env=KOALA_OIDC_CLIENT_SECRET');
    expect(script).not.toContain(VALUES.KOALA_OIDC_CLIENT_SECRET);
    const bundle = renderSignInBundle('nextcloud', cloud, VALUES);
    expect(JSON.stringify(bundle.afterReady)).not.toContain(VALUES.KOALA_OIDC_CLIENT_SECRET);
    expect(bundle.env).toContainEqual({ name: 'KOALA_OIDC_CLIENT_SECRET', secretKey: 'KOALA_OIDC_CLIENT_SECRET' });
    expect(bundle.env).toContainEqual({ name: 'KOALA_APP_HOSTS', secretKey: 'KOALA_APP_HOSTS' });
    expect(bundle.secretData.KOALA_APP_HOSTS).toBe(VALUES.KOALA_APP_HOSTS);
  });

  it('names the image of Koala\'s own whose commands a sign-in runs, for Odoo and Nextcloud, and none for an app set up through its own API', () => {
    const imageOf = (app: string) => renderSignInBundle(app, BUILT_IN_APP_SIGN_IN[app]!, VALUES).image;
    expect(imageOf('odoo')).toBe(ODOO_IMAGE);
    expect(imageOf('nextcloud')).toBe(NEXTCLOUD_IMAGE);
    expect(imageOf('audiobookshelf')).toBeUndefined();
    expect(imageOf('navidrome')).toBeUndefined();
  });

  it('makes a Nextcloud admin of whoever holds its admin role, by the groups claim user_oidc reads at every sign-in, and an ordinary user of the rest', () => {
    expect(appRoleClaims('nextcloud', 'admin')).toEqual({ groups: ['admin'] });
    expect(appRoleClaims('nextcloud', 'user')).toEqual({ groups: [] });
    expect(appRolesOf('nextcloud')).toMatchObject({ normal: 'user', admin: 'admin' });
  });

  it('has Nextcloud end sessions by root\'s back-channel logout and app passwords by occ, keep a removed person\'s account, and delete it by occ only when they are removed for good', () => {
    const cloud = BUILT_IN_APP_SIGN_IN.nextcloud as Extract<AppSignIn, { method: 'oidc' }>;
    expect(backChannelPathOf(cloud)).toBe('/index.php/apps/user_oidc/backchannel-logout/koala');
    const occ = ['runuser', '-u', 'www-data', '--', 'php', '/var/www/html/occ'];
    expect(cloud.accounts).toEqual({
      endSessions: {
        backChannelPath: '/index.php/apps/user_oidc/backchannel-logout/koala',
        tokens: { container: 'nextcloud', command: [...occ, 'user:auth-tokens:delete', '--last-used-before=9999-12-31'] },
      },
      disable: 'none',
      admit: 'at-sign-in',
      removeForGood: { container: 'nextcloud', command: [...occ, 'user:delete'] },
    });
  });

  it('refuses a custom spec that would run a command for an app\'s tokens or to delete an account', () => {
    const { accounts: _accounts, ...odoo } = BUILT_IN_APP_SIGN_IN.odoo as Extract<AppSignIn, { method: 'oidc' }>;
    const custom: AppSignIn = {
      ...odoo,
      delivery: [{ kind: 'env', map: {} }],
      accounts: { endSessions: { backChannelPath: '/logout', tokens: { container: 'app', command: ['forget'] } }, disable: 'none', admit: 'at-sign-in', removeForGood: { container: 'app', command: ['delete'] } },
    };
    expect(validateAppSignIn(custom, { builtIn: false })).toContain('custom app specs cannot run commands to end sessions or disable accounts');
    expect(validateAppSignIn({ ...custom, accounts: { endSessions: 'edge', disable: 'none', admit: 'at-sign-in', removeForGood: { container: 'app', command: ['delete'] } } }, { builtIn: false }))
      .toContain('custom app specs cannot run commands to end sessions or disable accounts');
  });

  it('keeps Odoo\'s accounts there when someone is removed for good, since Koala has no way yet to delete them', () => {
    expect(BUILT_IN_APP_SIGN_IN.odoo).toMatchObject({ accounts: { removeForGood: 'none' } });
  });

  it('refuses a custom spec that would reach an app through its own API, and any spec that reaches one without naming it', () => {
    const { accounts: _accounts, ...odoo } = BUILT_IN_APP_SIGN_IN.odoo as Extract<AppSignIn, { method: 'oidc' }>;
    const custom: AppSignIn = { ...odoo, delivery: [{ kind: 'api' }], accounts: { endSessions: 'edge', disable: 'none', admit: 'at-sign-in', removeForGood: 'api' }, api: { adapter: 'immich', service: 'app', port: 80 } };
    expect(validateAppSignIn(custom, { builtIn: false })).toContain('custom app specs cannot reach an app through its own API');
    const { api: _api, ...unnamed } = custom;
    expect(validateAppSignIn(unnamed, { builtIn: true })).toContain('a sign-in that sets up or reaches accounts through the app\'s own API must name that API (api)');
    expect(validateAppSignIn({ ...custom, api: { adapter: 'immich', service: '', port: 0 } }, { builtIn: true })).toContain('the app\'s API must name its Service and a port');
  });

  it('refuses custom specs that claim a PKCE exemption, a reserved claim for roles, roles they do not give a value, or exec steps', () => {
    const bad: AppSignIn = {
      method: 'oidc',
      oidc: { redirectPaths: ['/cb'], pkce: { unsupported: 'no' }, tokenAuth: 'client_secret_post', scopes: ['openid'] },
      delivery: [{ kind: 'exec', container: 'app', command: ['setup'] }],
      appRoles: { claim: 'sub', normal: 'reader', admin: 'boss', values: { reader: 'reader' } },
      accounts: { endSessions: { container: 'app', command: ['logout'] }, disable: { container: 'app', command: ['lock'] }, admit: 'at-sign-in', removeForGood: 'none' },
      addressInConfig: false,
    };
    const problems = validateAppSignIn(bad, { builtIn: false });
    expect(problems).toContain('custom app specs cannot exempt themselves from PKCE');
    expect(problems).toContain('custom app specs must use client_secret_basic');
    expect(problems).toContain('custom app specs cannot run exec sign-in steps');
    expect(problems).toContain('the role claim "sub" is reserved and cannot be overridden');
    expect(problems).toContain('the admin role "boss" has no value for its claim');
    expect(problems).toContain('custom app specs cannot run commands to end sessions or disable accounts');
  });

  it('refuses a spec that does not say how a person\'s sessions there end and how their account is disabled', () => {
    const { accounts: _accounts, ...unsaid } = BUILT_IN_APP_SIGN_IN.odoo as Extract<AppSignIn, { method: 'oidc' }>;
    expect(validateAppSignIn(unsaid as unknown as AppSignIn, { builtIn: false })).toContain('oidc sign-in must say how a person\'s sessions end and how their account is disabled (accounts)');
    const edgeOnly: AppSignIn = { ...unsaid, delivery: [{ kind: 'env', map: {} }], accounts: { endSessions: 'edge', disable: 'none', admit: 'at-sign-in', removeForGood: 'none' } };
    expect(validateAppSignIn(edgeOnly, { builtIn: false })).toEqual([]);
  });

  it('lets a spec, a custom one too, end sessions through root\'s back-channel logout at a path of the app, and names that path', () => {
    const { accounts: _accounts, ...odoo } = BUILT_IN_APP_SIGN_IN.odoo as Extract<AppSignIn, { method: 'oidc' }>;
    const hearing: AppSignIn = { ...odoo, delivery: [{ kind: 'env', map: {} }], accounts: { endSessions: { backChannelPath: '/oauth/backchannel-logout' }, disable: 'none', admit: 'at-sign-in', removeForGood: 'none' } };
    expect(validateAppSignIn(hearing, { builtIn: false })).toEqual([]);
    expect(backChannelPathOf(hearing)).toBe('/oauth/backchannel-logout');
    expect(backChannelPathOf(BUILT_IN_APP_SIGN_IN.odoo)).toBeUndefined();
    expect(backChannelPathOf(BUILT_IN_APP_SIGN_IN.vllm)).toBeUndefined();
    expect(backChannelPathOf(undefined)).toBeUndefined();
    for (const wrong of ['oauth/logout', '//elsewhere.example/logout', '/logout?next=1', '/logout#x', 'https://elsewhere.example/logout']) {
      expect(validateAppSignIn({ ...hearing, accounts: { endSessions: { backChannelPath: wrong }, disable: 'none', admit: 'at-sign-in', removeForGood: 'none' } }, { builtIn: false })).toContain(`the back-channel logout path "${wrong}" must be a path of the app itself, starting with one "/"`);
    }
  });
});

describe('an app with no OpenID Connect that Koala makes accounts in', () => {
  it('is known to root by a client with Koala\'s own path on the app\'s address, so its owner can share it like any app root signs people in to', () => {
    expect(signInClientOf(ACCOUNT_APP_SIGN_IN)).toEqual({ redirectPaths: ['/.koala/auth/callback'], tokenAuth: 'client_secret_basic', scopes: [] });
    expect(signInClientOf(BUILT_IN_APP_SIGN_IN.audiobookshelf)).toMatchObject({ redirectPaths: ['/auth/openid/callback', '/auth/openid/mobile-redirect'], tokenAuth: 'client_secret_basic' });
    expect(signInClientOf(BUILT_IN_APP_SIGN_IN.vllm)).toBeUndefined();
    expect(signInClientOf(undefined)).toBeUndefined();
  });

  it('hands its pod only what its description says, and has Koala take its administration over once it is up, handing it no client of root', () => {
    expect(renderSignInBundle('music', ACCOUNT_APP_SIGN_IN, VALUES)).toEqual({
      secretName: 'music-sign-in', secretData: {}, mounts: [],
      env: [{ name: 'MUSIC_WELCOME', value: '<a href="/.koala/auth/start">Sign in with Koala</a>' }],
      afterReady: [{ kind: 'api', api: { adapter: 'music', service: 'music', port: 4533 } }],
    });
  });

  it('is described with what does not work in it', () => {
    expect(signInSummaryOf('music', ACCOUNT_APP_SIGN_IN)).toEqual({
      mode: 'account', automatic: true, label: 'Koala signs people in',
      description: 'Koala makes an account in this app for each person who may use it and signs them in to it once they have signed in to Koala. Phone apps for it do not work.',
    });
  });

  it('is refused when it names no API, lets people in any other way than as Koala hands them over, or is a person\'s own spec', () => {
    expect(validateAppSignIn(ACCOUNT_APP_SIGN_IN, { builtIn: true })).toEqual([]);
    expect(validateAppSignIn(ACCOUNT_APP_SIGN_IN, { builtIn: false })).toEqual(['custom app specs cannot have Koala make accounts in an app']);
    expect(validateAppSignIn({ ...ACCOUNT_APP_SIGN_IN, api: { ...ACCOUNT_APP_SIGN_IN.api, port: 0 } }, { builtIn: true })).toEqual(['the app\'s API must name its Service and a port']);
    expect(validateAppSignIn({ ...ACCOUNT_APP_SIGN_IN, accounts: { ...ACCOUNT_APP_SIGN_IN.accounts, admit: 'api' } }, { builtIn: true })).toEqual(['an app Koala makes accounts in lets people in as Koala hands them over (admit: at-hand-over)']);
    expect(validateAppSignIn({ ...ACCOUNT_APP_SIGN_IN, appRoles: { ...ACCOUNT_APP_SIGN_IN.appRoles, admin: 'boss' } }, { builtIn: true })).toEqual(['the admin role "boss" has no value for its claim']);
    const oidc = BUILT_IN_APP_SIGN_IN.audiobookshelf as Extract<AppSignIn, { method: 'oidc' }>;
    expect(validateAppSignIn({ ...oidc, accounts: { ...oidc.accounts, admit: 'at-hand-over' } }, { builtIn: true })).toEqual(['only an app Koala makes accounts in lets people in as Koala hands them over']);
  });
});

describe('sign-in delivery adapters and bundle rendering', () => {
  it('sets Audiobookshelf up after it is ready through its own API, handing the step root\'s address and the app\'s client, and nothing to the pod', () => {
    const bundle = renderSignInBundle('audiobookshelf', BUILT_IN_APP_SIGN_IN.audiobookshelf!, VALUES);
    expect(bundle).toEqual({
      secretName: 'audiobookshelf-sign-in',
      secretData: {},
      env: [],
      mounts: [],
      afterReady: [{
        kind: 'api',
        api: { adapter: 'audiobookshelf', service: 'audiobookshelf', port: 80 },
        given: { issuer: VALUES.KOALA_OIDC_ISSUER, clientId: VALUES.KOALA_OIDC_CLIENT_ID, clientSecret: VALUES.KOALA_OIDC_CLIENT_SECRET, roleClaim: 'groups' },
      }],
    });
  });

  it('keeps secrets only in secretData and references them via secretKey, never plaintext Deployment env', () => {
    const bundle = renderSignInBundle('odoo', BUILT_IN_APP_SIGN_IN.odoo!, VALUES);
    expect(bundle.secretName).toBe('odoo-sign-in');
    expect(bundle.secretData.KOALA_OIDC_CLIENT_SECRET).toBe(VALUES.KOALA_OIDC_CLIENT_SECRET);
    const secretEnv = bundle.env.find((entry) => entry.name === 'KOALA_OIDC_CLIENT_SECRET');
    expect(secretEnv).toEqual({ name: 'KOALA_OIDC_CLIENT_SECRET', secretKey: 'KOALA_OIDC_CLIENT_SECRET' });
    expect(secretEnv?.value).toBeUndefined();
    expect(bundle.mounts).toEqual([]);
    expect(bundle.afterReady).toEqual([{ kind: 'exec', container: 'odoo', command: ['koala-sign-in-setup'] }]);
    expect(JSON.stringify(bundle.afterReady)).not.toContain(VALUES.KOALA_OIDC_CLIENT_SECRET);
  });

  it('sets an app up through its own API after it is ready, handing the set-up root\'s address, the app\'s client and the role claim, and nothing to its pod', () => {
    expect(renderSignInBundle('immich', BUILT_IN_APP_SIGN_IN.immich!, VALUES)).toEqual({
      secretName: 'immich-sign-in',
      secretData: {},
      env: [],
      mounts: [],
      afterReady: [{
        kind: 'api',
        api: { adapter: 'immich', service: 'immich', port: 2283 },
        given: { issuer: VALUES.KOALA_OIDC_ISSUER, clientId: VALUES.KOALA_OIDC_CLIENT_ID, clientSecret: VALUES.KOALA_OIDC_CLIENT_SECRET, roleClaim: 'immich_role' },
      }],
    });
  });

  it('escapes interpolated secrets safely for json, yaml and xml file formats', () => {
    const spec: AppSignIn = {
      method: 'oidc',
      oidc: { redirectPaths: ['/cb'], pkce: 'S256', tokenAuth: 'client_secret_basic', scopes: ['openid'] },
      delivery: [
        { kind: 'file', path: '/etc/app/config.json', format: 'json', template: '{"secret":"{{KOALA_OIDC_CLIENT_SECRET}}"}', mode: 'mount' },
        { kind: 'file', path: '/etc/app/config.xml', format: 'xml', template: '<secret>{{KOALA_OIDC_CLIENT_SECRET}}</secret>', mode: 'mount' },
        { kind: 'file', path: '/etc/app/config.yaml', format: 'yaml', template: 'secret: {{KOALA_OIDC_CLIENT_SECRET}}\n', mode: 'seed' },
      ],
      appRoles: { claim: 'groups', normal: 'user', admin: 'admin', values: { user: ['user'], admin: ['admin'] } },
      accounts: { endSessions: 'edge', disable: 'none', admit: 'at-sign-in', removeForGood: 'none' },
      addressInConfig: false,
    };
    const bundle = renderSignInBundle('demo', spec, VALUES);
    const jsonKey = bundle.mounts.find((m) => m.path === '/etc/app/config.json')!.secretKey;
    expect(JSON.parse(bundle.secretData[jsonKey]!)).toEqual({ secret: VALUES.KOALA_OIDC_CLIENT_SECRET });
    const xmlKey = bundle.mounts.find((m) => m.path === '/etc/app/config.xml')!.secretKey;
    expect(bundle.secretData[xmlKey]).toBe('<secret>sec&quot;ret&lt;with&gt;\nnewline</secret>');
    const yamlKey = bundle.mounts.find((m) => m.path === '/etc/app/config.yaml')!.secretKey;
    expect(bundle.secretData[yamlKey]).toContain(JSON.stringify(VALUES.KOALA_OIDC_CLIENT_SECRET));
  });

  it('refuses an unknown delivery kind loudly', () => {
    const bad = {
      ...BUILT_IN_APP_SIGN_IN.odoo!,
      delivery: [{ kind: 'mystery' }],
    } as unknown as AppSignIn;
    expect(() => renderSignInBundle('odoo', bad, VALUES, DEFAULT_DELIVERY_REGISTRY)).toThrow(/no sign-in delivery adapter for kind "mystery"/);
  });

  it('produces identical bundles on re-run and truthful UI summaries', () => {
    expect(renderSignInBundle('odoo', BUILT_IN_APP_SIGN_IN.odoo!, VALUES)).toEqual(renderSignInBundle('odoo', BUILT_IN_APP_SIGN_IN.odoo!, VALUES));
    expect(signInSummaryOf('odoo')).toMatchObject({ mode: 'oidc', automatic: true });
    expect(signInSummaryOf('minio')).toMatchObject({ mode: 'app-own', automatic: false });
    expect(signInSummaryOf('vllm')).toMatchObject({ mode: 'edge-only', automatic: true });
    expect(signInSummaryOf('palworld')).toMatchObject({ mode: 'none', automatic: false });
  });
});
