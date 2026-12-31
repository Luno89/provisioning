import { describe, expect, it, vi } from 'vitest';
import { decryptValue, generateKey, looksEncrypted, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { ACCOUNT_APP, saveAccountApp } from '../../infrastructure/testing/account-app.js';
import { saveBackChannelApp } from '../../infrastructure/testing/back-channel-app.js';
import { BUILT_IN_APP_SIGN_IN, koalaSetsUp } from '../../infrastructure/index.js';
import { KeepsItsOwnLogin } from '../lib/app-accounts.js';
import { APP_APIS, type AccountAppAdapter, type AccountReach, type AppAdapter, type AppApiAdapter, type AppHttp, type AppPerson } from './app-apis.js';
import { AppSignIn, deploymentSignInHosts, type EnsuredAppSignIn } from './AppSignIn.js';

const made = (ensured: EnsuredAppSignIn | { waiting: string } | undefined): EnsuredAppSignIn => {
  if (!ensured || 'waiting' in ensured) throw new Error(`expected a sign-in, got ${JSON.stringify(ensured)}`);
  return ensured;
};

const key = generateKey();

const dep = (over: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({
  id: 'dep-1',
  name: 'shop',
  clusterId: 'c1',
  ownerId: 'u1',
  strategy: 'native',
  appType: 'odoo',
  status: 'running',
  isExposedPublicly: true,
  publicHostname: 'shop-bo.koala.app',
  publicExposureUrl: 'https://shop.bo.koala.app',
  isExposedLocally: true,
  localExposureUrl: 'http://shop.localhost:8080',
  ...over,
}) as DeploymentMetadata;

async function setupSignIn(
  deployments: DeploymentMetadata[] = [dep()],
  clients = {
    create: vi.fn().mockResolvedValue({
      clientId: 'app-sso-1',
      clientSecret: 'secret-1',
      deploymentId: 'dep-1',
      kind: 'app-sso',
      appType: 'odoo',
      name: 'shop',
      redirectUris: [],
      createdAt: '2026-12-10T00:00:00.000Z',
      issuer: 'https://root.example/oidc',
      tokenEndpoint: 'https://root.example/oidc/token',
    }),
    updateHosts: vi.fn().mockResolvedValue({ clientId: 'app-sso-1' }),
    revokeForDeployment: vi.fn().mockResolvedValue(undefined),
  },
  apis: Readonly<Record<string, AppAdapter>> = {},
) {
  const db = memoryDatabase();
  await db.accounts.saveUser({ id: 'u1', email: 'owner@example.com' } as never);
  for (const item of deployments) await db.infrastructure.saveDeployment(item);
  const asked: string[] = [];
  const api: AppApiAdapter = {
    setUp: async (_http, given, held, keep) => {
      asked.push(`set up ${given.clientId} holding ${held.password ?? 'no password'} and ${held.apiKey ?? 'no key'}`);
      await keep({ password: 'made-password' });
      await keep({ password: 'made-password', apiKey: 'made-key' });
    },
    endSessions: async (_http, apiKey, person, known) => {
      if (person.email === 'moved@example.com') throw new Error(`no account under its email among ${known.join(', ')}`);
      asked.push(`end ${person.email ?? `${person.sub}, by subject alone,`} with ${apiKey}`);
    },
    disable: async (_http, apiKey, person) => { asked.push(`disable ${person.email} with ${apiKey}`); },
    admit: async (_http, apiKey, person, _known, role) => {
      if (person.email === 'stuck@example.com') throw new Error('its API refused');
      asked.push(`admit ${person.email} as ${String(role)} with ${apiKey}`);
    },
    removeForGood: async (_http, apiKey, person) => { asked.push(`remove ${person.email} with ${apiKey}`); },
  };
  const immich = {
    setUp: vi.fn<AppApiAdapter['setUp']>(async (_http, _given, _held, keep) => { await keep({ password: 'admin-pw', apiKey: 'api-key-1' }); }),
    removeForGood: vi.fn<AccountReach>(async () => undefined),
  };
  const service = new AppSignIn({ db, clients, rootUrl: 'https://root.example', dataKey: key, apis: { audiobookshelf: api, immich, ...apis } });
  return { db, clients, service, asked, api: immich };
}

const noCommands = async (): Promise<void> => { throw new Error('this app is reached through its API, never a command'); };
const httpOf = (name: string): AppHttp => Object.assign(async () => new Response(name), { app: name });

const throughApi = (asked: string[]) => {
  const at = async (dep: { id: string }) => {
    asked.push(`reach ${dep.id}`);
    return async () => new Response('{}');
  };
  return { exec: noCommands, at };
};

describe('AppSignIn', () => {
  it('collects public flat, nested, preview and local origins with primary first', () => {
    expect(deploymentSignInHosts(dep({ previewPublicUrl: 'https://shop-preview.bo.koala.app' }))).toEqual([
      'https://shop.bo.koala.app',
      'https://shop-bo.koala.app',
      'https://shop-preview.bo.koala.app',
      'https://shop-preview-bo.koala.app',
      'http://shop.localhost:8080',
    ]);
  });

  it('sets up no app under an email that is no longer its owner\'s, and says what brings it back', async () => {
    const { db, clients, service } = await setupSignIn();
    await db.accounts.savePersonFromRoot({ id: 'bo', email: (await db.accounts.getUserById('u1'))!.email }, '2026-12-27T00:00:00.000Z');
    await expect(service.ensure('dep-1')).rejects.toThrow('this Koala does not know its owner\'s email now that somebody else has the one it knew: sign in to this Koala again');
    expect(clients.create).not.toHaveBeenCalled();
  });

  it('registers an app-sso client on first ensure, persists credentials, renders the bundle, and updates hosts on re-run', async () => {
    const { clients, service } = await setupSignIn();

    const first = made(await service.ensure('dep-1'));
    expect(first?.created).toBe(true);
    expect(clients.create).toHaveBeenCalledWith({
      deploymentId: 'dep-1',
      kind: 'app-sso',
      name: 'shop',
      appType: 'odoo',
      hosts: ['https://shop.bo.koala.app', 'https://shop-bo.koala.app', 'http://shop.localhost:8080'],
    });
    expect(first?.bundle.secretName).toBe('odoo-sign-in');
    expect(first?.bundle.secretData.KOALA_OIDC_CLIENT_ID).toBe('app-sso-1');
    expect(first?.bundle.secretData.KOALA_OIDC_CLIENT_SECRET).toBe('secret-1');
    expect(first?.bundle.secretData.KOALA_APP_URL).toBe('https://shop.bo.koala.app');
    expect(first?.bundle.secretData.KOALA_OIDC_REDIRECT_URI).toBe('https://shop.bo.koala.app/auth_oauth/signin');
    expect(first?.bundle.afterReady).toHaveLength(1);
    expect(first?.bundle.secretData).not.toHaveProperty('KOALA_APP_HOSTS');

    const second = made(await service.ensure('dep-1'));
    expect(second?.created).toBe(false);
    expect(clients.create).toHaveBeenCalledTimes(1);
    expect(clients.updateHosts).toHaveBeenCalledWith('app-sso-1', ['https://shop.bo.koala.app', 'https://shop-bo.koala.app', 'http://shop.localhost:8080'], {});
    expect(second?.bundle).toEqual(first?.bundle);
  });

  it('tells root which project an app is on as it registers it and on every sign-in sync after, so root signs the project\'s people in to it', async () => {
    const { clients, service } = await setupSignIn([dep({ gitappProjectId: 'p-shop' })]);
    made(await service.ensure('dep-1'));
    expect(clients.create).toHaveBeenCalledWith(expect.objectContaining({ deploymentId: 'dep-1', projectId: 'p-shop' }));
    made(await service.ensure('dep-1'));
    expect(clients.updateHosts).toHaveBeenLastCalledWith('app-sso-1', expect.any(Array), { projectId: 'p-shop' });
  });

  it('tells root the path an app hears back-channel logout at, by its description, as it registers it and on every sign-in sync after', async () => {
    const { db, clients, service } = await setupSignIn([dep({ appType: 'chat' })]);
    await saveBackChannelApp(db, 'chat');
    made(await service.ensure('dep-1'));
    expect(clients.create).toHaveBeenCalledWith(expect.objectContaining({ appType: 'chat', backChannelPath: '/oauth/backchannel-logout' }));
    made(await service.ensure('dep-1'));
    expect(clients.updateHosts).toHaveBeenLastCalledWith('app-sso-1', expect.any(Array), { backChannelPath: '/oauth/backchannel-logout' });
  });

  it('says an unexposed app waits for an address, and gives no sign-in to an app that has none', async () => {
    const { clients, service } = await setupSignIn([
      dep({ id: 'unexposed', name: 'unexposed', isExposedPublicly: false, isExposedLocally: false }),
      dep({ id: 'minio', name: 'minio', appType: 'minio' }),
    ]);
    expect(await service.ensure('unexposed')).toEqual({ waiting: 'sign-in through Koala is set up once the app has an address' });
    expect(await service.ensure('minio')).toBeUndefined();
    expect(clients.create).not.toHaveBeenCalled();
  });

  it('follows an app\'s new address: moves its sign-in there and has an Odoo, which keeps its address in its config, synced again', async () => {
    const { clients, service } = await setupSignIn([dep(), dep({ id: 'minio', name: 'minio', appType: 'minio' })]);
    const first = await service.syncHosts('dep-1');
    expect(first).toMatchObject({ synced: true, needsConfigSync: true, ensured: { clientId: 'app-sso-1', created: true } });
    const moved = await service.syncHosts('dep-1');
    expect(moved).toMatchObject({ synced: true, needsConfigSync: true, ensured: { created: false } });
    expect(clients.updateHosts).toHaveBeenCalledWith('app-sso-1', ['https://shop.bo.koala.app', 'https://shop-bo.koala.app', 'http://shop.localhost:8080'], {});
    expect(await service.syncHosts('minio')).toEqual({ synced: false, needsConfigSync: false });
  });

  it('hands a Nextcloud every address it is reached at now, the main one first, and no longer one it lost', async () => {
    const { db, service } = await setupSignIn([dep({ appType: 'nextcloud' })]);
    expect(made(await service.ensure('dep-1')).bundle.secretData).toMatchObject({
      KOALA_APP_URL: 'https://shop.bo.koala.app',
      KOALA_APP_HOSTS: 'https://shop.bo.koala.app https://shop-bo.koala.app http://shop.localhost:8080',
    });
    await db.infrastructure.saveDeploymentInfo({ id: 'dep-1', isExposedPublicly: false });
    expect(made(await service.ensure('dep-1')).bundle.secretData).toMatchObject({ KOALA_APP_URL: 'http://shop.localhost:8080', KOALA_APP_HOSTS: 'http://shop.localhost:8080' });
  });

  it('shows on the app\'s page that sign-in waits for an address when the app lost its last one', async () => {
    const { db, clients, service } = await setupSignIn([dep({ isExposedPublicly: false, isExposedLocally: false })]);
    expect(await service.syncHosts('dep-1')).toEqual({ synced: false, needsConfigSync: false });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ signInStatus: 'waiting', signInReason: 'sign-in through Koala is set up once the app has an address' });
    expect(clients.create).not.toHaveBeenCalled();
  });

  it('runs afterReady exec steps and propagates errors without swallowing', async () => {
    const { service } = await setupSignIn([dep()], {
      create: vi.fn().mockResolvedValue({ clientId: 'c1', clientSecret: 's1' }),
      updateHosts: vi.fn(),
      revokeForDeployment: vi.fn().mockRejectedValue(new Error('root unreachable')),
    });
    const ensured = made(await service.ensure('dep-1'));
    const ran: Array<{ container: string; command: readonly string[] }> = [];
    await service.applyAfterReady('dep-1', ensured!.bundle, { exec: async (container, command) => { ran.push({ container, command }); }, at: async () => { throw new Error('Odoo is set up by a command, never its API'); } });
    expect(ran).toEqual([{ container: 'odoo', command: ['koala-sign-in-setup'] }]);
    await expect(service.revoke('dep-1')).rejects.toThrow('root unreachable');
  });

  it('sets an app up through its own API with root\'s client, and keeps the administrator it made there sealed on the app, handing it back the next time', async () => {
    const { db, service, api } = await setupSignIn([dep({ appType: 'immich' })]);
    const ensured = made(await service.ensure('dep-1'));
    const reached: string[] = [];
    const at = async (target: { service: string; port: number }) => { reached.push(`${target.service}:${target.port}`); return httpOf('photos'); };

    await service.applyAfterReady('dep-1', ensured.bundle, { exec: noCommands, at });
    expect(reached).toEqual(['immich:2283']);
    expect(api.setUp).toHaveBeenCalledWith(expect.objectContaining({ app: 'photos' }), { issuer: 'https://root.example/oidc', clientId: 'app-sso-1', clientSecret: 'secret-1', roleClaim: 'immich_role' }, {}, expect.any(Function));
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ appAdminPassword: 'admin-pw', appApiKey: 'api-key-1' });

    await service.applyAfterReady('dep-1', ensured.bundle, { exec: noCommands, at });
    expect(api.setUp).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { password: 'admin-pw', apiKey: 'api-key-1' }, expect.any(Function));
  });

  it('refuses to set an app up through its API without its record, where the key Koala holds to it is kept, or with an API Koala does not know', async () => {
    const { service } = await setupSignIn([dep({ appType: 'immich' })]);
    const ensured = made(await service.ensure('dep-1'));
    await expect(service.applyAfterReady(undefined, ensured.bundle, { exec: noCommands, at: async () => httpOf('photos') })).rejects.toThrow('an app set up through its own API needs its deployment record, to keep the key Koala holds to that API');
    const unknown = { ...ensured.bundle, afterReady: ensured.bundle.afterReady.map((step) => (step.kind === 'api' ? { ...step, api: { ...step.api, adapter: 'mystery' } } : step)) };
    await expect(service.applyAfterReady('dep-1', unknown, { exec: noCommands, at: async () => httpOf('photos') })).rejects.toThrow('Koala has no way to reach the API "mystery" that this app\'s sign-in names');
  });

  it('keeps each thing an app\'s set-up makes on the app as the set-up hands it over, the administrator and then the key to its API', async () => {
    const { db, service, asked } = await setupSignIn([dep({ id: 'books', name: 'books', appType: 'audiobookshelf' })]);
    const ensured = made(await service.ensure('books'));
    await service.applyAfterReady('books', ensured.bundle, { exec: noCommands, at: async () => httpOf('books') });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ appAdminPassword: 'made-password', appApiKey: 'made-key' });
    expect(asked).toEqual(['set up app-sso-1 holding no password and no key']);
  });

  it('has every built-in app that reaches its accounts through its own API name one Koala can do each of those things through', () => {
    const reaches = ['endSessions', 'disable', 'admit', 'removeForGood'] as const;
    const throughApis = Object.entries(BUILT_IN_APP_SIGN_IN).flatMap(([appType, signIn]) => (koalaSetsUp(signIn) && signIn.api ? [{ appType, signIn, api: signIn.api }] : []));
    expect(throughApis.map((one) => one.appType).sort()).toEqual(['audiobookshelf', 'immich', 'navidrome']);
    for (const { appType, signIn, api } of throughApis) {
      const adapter = APP_APIS[api.adapter];
      expect(adapter, `${appType} names the API "${api.adapter}"`).toBeDefined();
      for (const reach of reaches.filter((one) => signIn.accounts[one] === 'api')) {
        expect((adapter as Partial<AppApiAdapter>)[reach],`${appType} says Koala reaches ${reach} through its API`).toBeTypeOf('function');
      }
      expect('handOver' in adapter!, `${appType} is ${signIn.method === 'account' ? '' : 'not '}one Koala makes accounts in`).toBe(signIn.method === 'account');
    }
  });
});

describe('what a narrowing of someone\'s access does in the apps they could sign in to', () => {
  it('runs the app\'s own commands for that person on each app it touches, by the app\'s description, and none on an app being removed', async () => {
    const { service } = await setupSignIn([
      dep({ id: 'shop', gitappProjectId: 'p1' }),
      dep({ id: 'other-project', name: 'other', gitappProjectId: 'p2' }),
      dep({ id: 'going', name: 'going', gitappProjectId: 'p1', status: 'destroying' }),
      dep({ id: 'models', name: 'models', appType: 'vllm', gitappProjectId: 'p1' }),
    ]);
    const ran: string[] = [];
    await service.revoked({ personId: 'cy', because: 'removed-from-project', projectId: 'p1', at: '2026-12-20T09:00:00.000Z' }, { exec: async (app, container, command) => {
      ran.push(`${app.id} ${container} ${command.join(' ')}`);
    }, at: async () => { throw new Error('no app here is reached through its API'); } });
    expect(ran).toEqual(['shop odoo koala-account disable cy', 'shop odoo koala-account end-sessions cy']);
  });

  it('carries on through every app when one cannot be reached, then fails naming each that could not be', async () => {
    const { service } = await setupSignIn([dep({ id: 'shop' }), dep({ id: 'books', name: 'books' })]);
    const ran: string[] = [];
    await expect(service.revoked({ personId: 'cy', because: 'signed-out-everywhere', at: '2026-12-20T09:00:00.000Z' }, { exec: async (app, _container, command) => {
      if (app.id === 'shop') throw new Error('its cluster did not answer');
      ran.push(`${app.id} ${command.join(' ')}`);
    }, at: async () => { throw new Error('no app here is reached through its API'); } })).rejects.toThrow('shop: its cluster did not answer');
    expect(ran).toEqual(['books koala-account end-sessions cy']);
  });

  it('reaches an app that keeps its accounts behind its API there with the key Koala holds, for the person by the email this Koala knows them by', async () => {
    const { db, service, asked } = await setupSignIn([dep({ id: 'books', name: 'books', appType: 'audiobookshelf', appApiKey: 'held-key' })]);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    await service.revoked({ personId: 'cy', because: 'removed-from-app', appId: 'books', at: '2026-12-20T09:00:00.000Z' }, throughApi(asked));
    expect(asked).toEqual(['reach books', 'disable cy@example.com with held-key', 'reach books', 'end cy@example.com with held-key']);
  });

  it('hands the app someone this Koala keeps no record of by their subject alone, for the app to find or refuse, and fails naming the app when it holds no key to the app\'s API yet', async () => {
    const keyed = await setupSignIn([dep({ id: 'books', name: 'books', appType: 'audiobookshelf', appApiKey: 'held-key' })]);
    await keyed.service.revoked({ personId: 'nobody', because: 'signed-out-everywhere', at: '2026-12-20T09:00:00.000Z' }, throughApi(keyed.asked));
    expect(keyed.asked).toEqual(['reach books', 'end nobody, by subject alone, with held-key']);

    const { db, service, asked } = await setupSignIn([dep({ id: 'books', name: 'books', appType: 'audiobookshelf' })]);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    await expect(service.revoked({ personId: 'cy', because: 'signed-out-everywhere', at: '2026-12-20T09:00:00.000Z' }, throughApi(asked)))
      .rejects.toThrow('books: Koala holds no key to books\'s API yet');
  });

  it('hands the app every email this Koala knows people by, and shows on the app\'s page when it could not end someone\'s sessions there', async () => {
    const { db, service, asked } = await setupSignIn([dep({ id: 'books', name: 'books', appType: 'audiobookshelf', appApiKey: 'held-key' })]);
    await db.accounts.saveUser({ id: 'mo', email: 'moved@example.com' } as never);
    await expect(service.revoked({ personId: 'mo', because: 'signed-out-everywhere', at: '2026-12-20T09:00:00.000Z' }, throughApi(asked)))
      .rejects.toThrow('books: no account under its email among owner@example.com, moved@example.com');
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({
      signInStatus: 'failed',
      signInReason: 'moved@example.com\'s sessions could not be ended in books: no account under its email among owner@example.com, moved@example.com',
    });
  });
});

describe('letting someone back in to the apps that keep their accounts behind their API', () => {
  const books = (over: Partial<DeploymentMetadata> = {}) => dep({ id: 'books', name: 'books', appType: 'audiobookshelf', appApiKey: 'held-key', ...over });

  it('lets the owner in as the app\'s admin and someone it is shared with as the app role their share names, and nobody else', async () => {
    const { db, service, asked } = await setupSignIn([books(), dep({ id: 'shop' })]);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    await service.admitted({ sub: 'u1', claims: [{ role: 'person' }] }, throughApi(asked).at);
    await service.admitted({ sub: 'cy', claims: [{ role: 'person' }, { role: 'app', app: 'books', as: 'user' }] }, throughApi(asked).at);
    await service.admitted({ sub: 'cy', claims: [{ role: 'person' }, { role: 'app', app: 'shop', as: 'user' }] }, throughApi(asked).at);
    expect(asked).toEqual(['reach books', 'admit owner@example.com as admin with held-key', 'reach books', 'admit cy@example.com as user with held-key']);
  });

  it('shows on the app\'s page that someone could not be let back in, and still lets them on into the Koala', async () => {
    const { db, service, asked } = await setupSignIn([books()]);
    await db.accounts.saveUser({ id: 'stuck', email: 'stuck@example.com' } as never);
    await service.admitted({ sub: 'stuck', claims: [{ role: 'app', app: 'books', as: 'user' }] }, throughApi(asked).at);
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ signInStatus: 'failed', signInReason: 'stuck@example.com could not be let back into books: its API refused' });
  });

  it('shows on the app\'s page that Koala has no way to let someone back in through an API that cannot, rather than letting nobody in quietly', async () => {
    const { db, service, asked } = await setupSignIn([books()], undefined, { audiobookshelf: { setUp: async () => undefined } });
    await service.admitted({ sub: 'u1', claims: [{ role: 'person' }] }, throughApi(asked).at);
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({
      signInStatus: 'failed',
      signInReason: 'owner@example.com could not be let back into books: books\'s sign-in says Koala lets people back in through its API, yet Koala has no way to do that there',
    });
  });
});

describe('removing someone for good from the apps that keep their accounts behind their API', () => {
  it('deletes the account of someone removed for good through the app\'s API, with the key Koala holds to it, naming them by the subject root signs them in with', async () => {
    const { db, service, api } = await setupSignIn([dep({ id: 'photos', name: 'photos', appType: 'immich', appApiKey: 'api-key-1' })]);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    const reached: string[] = [];
    await service.revoked({ personId: 'cy', because: 'account-removed', at: '2026-12-20T09:00:00.000Z' }, { exec: noCommands, at: async (app, target) => { reached.push(`${app.id} ${target.service}:${target.port}`); return httpOf('photos'); } });
    expect(reached).toEqual(['photos immich:2283']);
    expect(api.removeForGood).toHaveBeenCalledWith(expect.objectContaining({ app: 'photos' }), 'api-key-1', { sub: 'cy', email: 'cy@example.com' }, ['owner@example.com', 'cy@example.com']);
  });

  it('deletes the account of someone removed for good from an app that knows them by email, and only ends the owner\'s sessions in their own app', async () => {
    const { db, service, asked } = await setupSignIn([dep({ id: 'books', name: 'books', appType: 'audiobookshelf', appApiKey: 'held-key' })]);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    await service.revoked({ personId: 'cy', because: 'account-removed', at: '2026-12-20T09:00:00.000Z' }, throughApi(asked));
    await service.revoked({ personId: 'u1', because: 'account-removed', at: '2026-12-20T09:00:00.000Z' }, throughApi(asked));
    expect(asked).toEqual(['reach books', 'remove cy@example.com with held-key', 'reach books', 'end owner@example.com with held-key']);
  });

  it('fails naming the app, and says so on its page, when its sign-in says Koala removes accounts through an API that cannot', async () => {
    const { db, service, asked } = await setupSignIn([dep({ id: 'books', name: 'books', appType: 'audiobookshelf', appApiKey: 'held-key' })], undefined, { audiobookshelf: { setUp: async () => undefined } });
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    await expect(service.revoked({ personId: 'cy', because: 'account-removed', at: '2026-12-20T09:00:00.000Z' }, throughApi(asked)))
      .rejects.toThrow('books: books\'s sign-in says Koala can remove an account through its API, yet Koala has no way to do that there');
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ signInStatus: 'failed', signInReason: expect.stringContaining('cy@example.com\'s account could not be removed in books') as unknown });
  });

  it('leaves the account of someone removed from an app that cannot disable it, root ending their sessions there itself', async () => {
    const { service, api } = await setupSignIn([dep({ id: 'photos', name: 'photos', appType: 'immich', appApiKey: 'api-key-1' })]);
    await service.revoked({ personId: 'cy', because: 'removed-from-app', appId: 'photos', at: '2026-12-20T09:00:00.000Z' }, { exec: noCommands, at: async () => httpOf('photos') });
    expect(api.removeForGood).not.toHaveBeenCalled();
  });

  it('fails the removal naming the app when Koala holds no key to its API yet', async () => {
    const { db, service, api } = await setupSignIn([dep({ id: 'photos', name: 'photos', appType: 'immich' })]);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    await expect(service.revoked({ personId: 'cy', because: 'account-removed', at: '2026-12-20T09:00:00.000Z' }, { exec: noCommands, at: async () => httpOf('photos') }))
      .rejects.toThrow('photos: Koala holds no key to photos\'s API yet; it gets one when sign-in through root is set up in the app');
    expect(api.removeForGood).not.toHaveBeenCalled();
  });
});

describe('what could not be done to someone\'s account in an app', () => {
  const REMOVED_AT = '2026-12-20T09:00:00.000Z';
  const removedAt = Date.parse(REMOVED_AT);
  const removed = { personId: 'cy', because: 'removed-from-app' as const, appId: 'books', at: REMOVED_AT };
  const asUser = (claimsAt: number, app = 'books') => ({ sub: 'cy', email: 'cy@example.com', claimsAt, claims: [{ role: 'app' as const, app, as: 'user' }] });
  const books = (over: Partial<DeploymentMetadata> = {}) => dep({ id: 'books', name: 'books', appType: 'audiobookshelf', appApiKey: 'held-key', signInStatus: 'applied', ...over });

  async function koala(deployments = [books()], apis: Parameters<typeof setupSignIn>[2] = undefined) {
    const made = await setupSignIn(deployments, undefined, apis);
    await made.db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    const down = new Set<string>();
    const reach = {
      exec: async (app: { id: string }, _container: string, command: readonly string[]) => {
        if (down.has(app.id)) throw new Error('its machine is off');
        made.asked.push(`${app.id} ${command.join(' ')}`);
      },
      at: async (app: { id: string }) => {
        if (down.has(app.id)) throw new Error('its machine is off');
        return httpOf(app.id);
      },
    };
    const shown = async (id = 'books') => {
      const { signInStatus, signInReason, accountsUndone } = (await made.db.infrastructure.getDeployments()).find((one) => one.id === id)!;
      return { signInStatus, signInReason, accountsUndone };
    };
    return { ...made, down, reach, shown };
  }

  it('is kept, and done once the app answers, for the person as this Koala knew them though it has forgotten them since', async () => {
    const { db, service, asked, down, reach, shown } = await koala();
    down.add('books');
    const kept = vi.fn();
    await expect(service.revoked(removed, reach, kept)).rejects.toThrow('books: its machine is off');
    expect(kept).toHaveBeenCalledOnce();
    expect(await shown()).toMatchObject({ signInStatus: 'failed', signInReason: 'cy@example.com\'s account could not be disabled in books: its machine is off' });
    await db.accounts.deleteUser('cy');
    expect(await service.appsLeft()).toEqual(['books']);
    expect(await service.carryOut('books', reach)).toBe(true);

    down.clear();
    expect(await service.carryOut('books', reach)).toBe(false);
    expect(asked).toEqual(['disable cy@example.com with held-key', 'end cy@example.com with held-key']);
    expect(await service.appsLeft()).toEqual([]);
    expect(await shown()).toEqual({ signInStatus: 'applied', signInReason: '', accountsUndone: '' });
    await service.revoked(removed, reach);
    expect(asked).toHaveLength(2);
  });

  it('is kept before the app is reached at all, so an app that never answers holds up nothing but itself', async () => {
    const { service, asked, reach } = await koala([books(), dep({ id: 'shop' })]);
    let kept = false;
    void service.revoked({ personId: 'cy', because: 'signed-out-everywhere', at: REMOVED_AT }, { ...reach, at: () => new Promise(() => undefined) }, () => { kept = true; });
    await vi.waitFor(() => { expect(asked).toEqual(['shop koala-account end-sessions cy']); });
    expect(kept).toBe(true);
    expect(await service.appsLeft()).toEqual(['books']);
  });

  it('no longer disables someone shared with again since they were removed: their older sessions there end and they are let back in', async () => {
    const { service, asked, down, reach } = await koala();
    down.add('books');
    await expect(service.revoked(removed, reach)).rejects.toThrow('its machine is off');
    await service.admitted(asUser(removedAt + 60_000), reach.at);
    down.clear();
    expect(await service.carryOut('books', reach)).toBe(false);
    expect(asked).toEqual(['end cy@example.com with held-key', 'admit cy@example.com as user with held-key']);
  });

  it('no longer disables someone back on the project of an app that lets people in at its own sign-in', async () => {
    const { service, asked, down, reach } = await koala([dep({ id: 'shop', gitappProjectId: 'p1' })]);
    down.add('shop');
    await expect(service.revoked({ personId: 'cy', because: 'removed-from-project', projectId: 'p1', at: REMOVED_AT }, reach)).rejects.toThrow('its machine is off');
    await service.admitted({ sub: 'cy', claims: [{ role: 'collaborator', project: 'p1' }], claimsAt: removedAt + 60_000 }, reach.at);
    down.clear();
    expect(await service.carryOut('shop', reach)).toBe(false);
    expect(asked).toEqual(['shop koala-account end-sessions cy']);
  });

  it('never lets someone back in on a sign-in from before they were removed, though it is heard of after', async () => {
    const { service, asked, reach } = await koala();
    await service.revoked(removed, reach);
    await service.admitted(asUser(removedAt - 1), reach.at);
    expect(asked).toEqual(['disable cy@example.com with held-key', 'end cy@example.com with held-key']);
    await service.admitted(asUser(removedAt + 1), reach.at);
    expect(asked[2]).toBe('admit cy@example.com as user with held-key');
  });

  it('lets someone in once the app answers, when it did not as they signed in', async () => {
    const { service, asked, down, reach, shown } = await koala();
    down.add('books');
    await service.admitted(asUser(removedAt), reach.at);
    expect(await shown()).toMatchObject({ accountsUndone: 'cy@example.com could not be let back into books: its machine is off' });
    down.clear();
    expect(await service.carryOut('books', reach)).toBe(false);
    expect(asked).toEqual(['admit cy@example.com as user with held-key']);
    expect(await shown()).toMatchObject({ signInStatus: 'applied', accountsUndone: '' });
  });

  it('is not tried again blindly in an app Koala holds no key to, says so on the app, and is done once sign-in is set up there', async () => {
    const { db, service, asked, reach, shown } = await koala([books({ appApiKey: '' })]);
    await expect(service.revoked(removed, reach)).rejects.toThrow('Koala holds no key to books\'s API yet');
    expect(await service.appsLeft()).toEqual([]);
    const said = 'cy@example.com\'s account could not be disabled in books: Koala holds no key to books\'s API yet; it gets one when sign-in through root is set up in the app';
    expect(await shown()).toEqual({ signInStatus: 'failed', signInReason: said, accountsUndone: said });

    await service.recordApplied('books', { status: 'running' });
    expect(await shown()).toEqual({ signInStatus: 'running', signInReason: '', accountsUndone: said });
    await db.infrastructure.saveDeploymentInfo({ id: 'books', appApiKey: 'made-key' });
    await service.recordApplied('books', { status: 'applied' });
    expect(await service.appsLeft()).toEqual(['books']);
    expect(await service.carryOut('books', reach)).toBe(false);
    expect(asked).toEqual(['disable cy@example.com with made-key', 'end cy@example.com with made-key']);
    expect(await shown()).toEqual({ signInStatus: 'applied', signInReason: '', accountsUndone: '' });
  });

  it('is not tried again blindly in an app whose version has no such account command, and is while the app\'s container is only not running yet', async () => {
    const { service, down, reach, shown } = await koala([dep({ id: 'shop' })]);
    const signedOut = { personId: 'cy', because: 'signed-out-everywhere' as const, at: REMOVED_AT };
    down.add('shop');
    await expect(service.revoked(signedOut, reach)).rejects.toThrow('its machine is off');
    expect(await service.appsLeft()).toEqual(['shop']);
    for (const missing of [
      'shop-7d9: OCI runtime exec failed: exec failed: unable to start container process: exec: "koala-account": executable file not found in $PATH: unknown',
      'shop-7d9: command terminated with exit code 127',
      'cloud-5c1: In Application.php line 743: Command "user:auth-tokens:delete" is not defined.',
      'cloud-5c1: There are no commands defined in the "user:auth-tokens" namespace.',
    ]) {
      await service.freeStuck();
      expect(await service.carryOut('shop', { ...reach, exec: async () => { throw new Error(missing); } })).toBe(false);
      expect(await shown('shop')).toMatchObject({ accountsUndone: `cy@example.com's account could not be reached in shop: this version of shop has no command Koala ends sessions with: ${missing}` });
      expect(await service.appsLeft()).toEqual([]);
    }
  });

  it('is kept and tried again in a Nextcloud whose commands failed, without another word to root, and is done for someone who never signed in to it', async () => {
    const { service, asked, down, reach, shown } = await koala([dep({ id: 'cloud', name: 'cloud', appType: 'nextcloud' })]);
    const occ = 'cloud runuser -u www-data -- php /var/www/html/occ';
    down.add('cloud');
    await expect(service.revoked({ personId: 'cy', because: 'removed-from-app', appId: 'cloud', at: REMOVED_AT }, reach)).rejects.toThrow('cloud: its machine is off');
    await expect(service.revoked({ personId: 'cy', because: 'account-removed', at: REMOVED_AT }, reach)).rejects.toThrow('cloud: its machine is off');
    expect(await shown('cloud')).toMatchObject({ accountsUndone: 'cy@example.com\'s account could not be reached in cloud: its machine is off' });
    down.clear();
    expect(await service.carryOut('cloud', reach)).toBe(false);
    expect([...asked].sort()).toEqual([`${occ} user:auth-tokens:delete --last-used-before=9999-12-31 cy`, `${occ} user:delete cy`]);
    expect(await shown('cloud')).toMatchObject({ accountsUndone: '' });
  });

  it('waits for a Nextcloud that is still installing itself, whose commands are not there yet', async () => {
    const { service, reach } = await koala([dep({ id: 'cloud', appType: 'nextcloud' })]);
    const installing = 'cloud-5c1: Nextcloud is not installed - only a limited number of commands are available\nThere are no commands defined in the "user:auth-tokens" namespace.';
    await expect(service.revoked({ personId: 'cy', because: 'signed-out-everywhere', at: REMOVED_AT }, { ...reach, exec: async () => { throw new Error(installing); } })).rejects.toThrow('Nextcloud is not installed');
    expect(await service.appsLeft()).toEqual(['cloud']);
    expect(await service.carryOut('cloud', reach)).toBe(false);
  });

  it('is tried once more when Koala starts again, though it could not be done before', async () => {
    const { service, reach } = await koala([books({ appApiKey: '' })]);
    await expect(service.revoked(removed, reach)).rejects.toThrow('Koala holds no key');
    await service.freeStuck();
    expect(await service.appsLeft()).toEqual(['books']);
    expect(await service.carryOut('books', reach)).toBe(false);
    expect(await service.appsLeft()).toEqual([]);
  });

  it('is shown beside a failed set-up of the app\'s sign-in, never in its place, and leaves with it still shown', async () => {
    const { service, down, reach, shown } = await koala();
    await service.recordApplied('books', { status: 'failed', error: 'its address does not resolve' });
    down.add('books');
    await expect(service.revoked(removed, reach)).rejects.toThrow('its machine is off');
    expect(await shown()).toEqual({ signInStatus: 'failed', signInReason: 'its address does not resolve', accountsUndone: 'cy@example.com\'s account could not be disabled in books: its machine is off' });
    down.clear();
    await service.carryOut('books', reach);
    expect(await shown()).toEqual({ signInStatus: 'failed', signInReason: 'its address does not resolve', accountsUndone: '' });
  });

  it('tells the app\'s owner when what is shown there changes', async () => {
    const told: string[] = [];
    const { db, clients, reach } = await koala();
    const service = new AppSignIn({ db, clients, rootUrl: 'https://root.example', dataKey: key, apis: { audiobookshelf: { setUp: async () => undefined } }, told: (ownerId) => { told.push(String(ownerId)); } });
    await expect(service.revoked(removed, reach)).rejects.toThrow('no way to do that there');
    expect(told).toEqual(['u1']);
    await expect(service.revoked({ ...removed, at: '2026-12-21T09:00:00.000Z' }, reach)).rejects.toThrow('no way to do that there');
    expect(told).toEqual(['u1']);
  });

  it('closes every app at once for someone who left the Koala, while it still knows them, and the removals heard after ask nothing more', async () => {
    const { db, service, asked, reach } = await koala([books(), books({ id: 'films', name: 'films' })]);
    await service.revoked({ ...removed, left: true }, reach);
    const [disabled, ended] = ['disable cy@example.com with held-key', 'end cy@example.com with held-key'];
    expect([...asked].sort()).toEqual([disabled, disabled, ended, ended]);
    await db.accounts.deleteUser('cy');
    await service.revoked({ ...removed, appId: 'films', left: true }, reach);
    expect(asked).toHaveLength(4);
  });

  it('hands the app what tells the person\'s account from others\': their earlier emails, the account they were found to have, and what is somebody else\'s', async () => {
    const seen: unknown[] = [];
    const found: Record<string, string> = { cy: 'a1', dee: 'a2' };
    const { db, service, reach } = await koala([books()], {
      audiobookshelf: { setUp: async () => undefined, admit: async (_http, _key, person, known) => { seen.push({ person, known }); return found[person.sub]; } },
    });
    await service.admitted(asUser(removedAt), reach.at);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.org', formerEmails: ['cy@example.com'], everyEmailKept: true } as never);
    await db.accounts.saveUser({ id: 'dee', email: 'cy@example.com' } as never);
    await service.admitted({ ...asUser(removedAt), email: 'cy@example.org' }, reach.at);
    await service.admitted({ ...asUser(removedAt), sub: 'dee', email: 'cy@example.com' }, reach.at);
    expect(seen).toEqual([
      { person: { sub: 'cy', email: 'cy@example.com' }, known: ['owner@example.com', 'cy@example.com'] },
      { person: { sub: 'cy', email: 'cy@example.org', formerEmails: ['cy@example.com'], everyEmailKept: true, account: 'a1', sharedEmails: ['cy@example.com'] }, known: ['owner@example.com', 'cy@example.org', 'cy@example.com'] },
      { person: { sub: 'dee', email: 'cy@example.com', othersAccounts: ['a1'] }, known: ['owner@example.com', 'cy@example.org', 'cy@example.com'] },
    ]);
  });

  it('hands the app no blank email for someone whose email another person has now', async () => {
    const seen: unknown[] = [];
    const { db, service, reach } = await koala([books()], {
      audiobookshelf: { setUp: async () => undefined, admit: async (_http, _key, person, known) => { seen.push({ person, known }); return person.sub; } },
    });
    await db.accounts.savePersonFromRoot({ id: 'dee', email: 'cy@example.com' }, '2026-12-27T00:00:00.000Z');
    await service.admitted({ ...asUser(removedAt), sub: 'dee', email: 'cy@example.com' }, reach.at);
    expect(seen).toEqual([{ person: { sub: 'dee', email: 'cy@example.com', everyEmailKept: true, sharedEmails: ['cy@example.com'] }, known: ['owner@example.com', 'cy@example.com'] }]);
  });

  it('is forgotten with the app once it is removed', async () => {
    const { db, service, down, reach } = await koala();
    down.add('books');
    await expect(service.revoked(removed, reach)).rejects.toThrow('its machine is off');
    await service.revoke('books');
    expect(await db.instances.getAppAccounts()).toEqual([]);
  });

  it('is left alone while its app is being removed', async () => {
    const { db, service, down, reach } = await koala();
    down.add('books');
    await expect(service.revoked(removed, reach)).rejects.toThrow('its machine is off');
    await db.infrastructure.saveDeploymentInfo({ id: 'books', status: 'destroying' });
    expect(await service.appsLeft()).toEqual([]);
    expect(await service.carryOut('books', reach)).toBe(false);
  });
});

describe('an app with no OpenID Connect that Koala makes accounts in', () => {
  const sharedWith = (sub: string, claimsAt = 1_000, as = 'user') => ({ sub, email: `${sub}@example.com`, claimsAt, claims: [{ role: 'app' as const, app: 'music', as }] });
  const at = (moment: number) => new Date(moment).toISOString();

  async function music(over: Partial<DeploymentMetadata> = {}) {
    const asked: string[] = [];
    const wrong: { why?: string | undefined; theirs?: boolean } = {};
    const during: { do?: () => Promise<void> } = {};
    let passwords = 0;
    const said = (what: string, admin: string, { email, account, password }: AppPerson) => {
      asked.push(`${what} ${email} with ${admin}, holding ${account ?? 'no account'} and ${password ?? 'no password'}`);
      if (wrong.why) throw new Error(wrong.why);
    };
    const adapter: AccountAppAdapter = {
      takeOver: async (_http, held, keep) => {
        asked.push(`take over holding ${held.password ?? 'no password'}`);
        await keep({ password: 'music-admin' });
        if (wrong.theirs) throw new KeepsItsOwnLogin('it has accounts Koala did not make, so it keeps them and its own login');
      },
      handOver: async (_http, admin, person, role, keep) => {
        said(`hand over as ${role}`, admin, person);
        await during.do?.();
        await keep({ account: person.account ?? `id-of-${person.sub}`, password: person.password ?? `password-${passwords += 1}` });
        return { set: { token: `token-of-${person.sub}` }, clear: [] };
      },
      endSessions: async (_http, admin, person) => { said('end', admin, person); },
      disable: async (_http, admin, person) => { said('disable', admin, person); },
      removeForGood: async (_http, admin, person) => { said('remove', admin, person); },
    };
    const made = await setupSignIn([dep({ id: 'music', name: 'music', appType: ACCOUNT_APP, appAdminPassword: 'music-admin', signInStatus: 'applied', ...over })], undefined, { music: adapter });
    await saveAccountApp(made.db);
    for (const id of ['cy', 'dee']) await made.db.accounts.saveUser({ id, email: `${id}@example.com` } as never);
    const reach = { exec: noCommands, at: async () => httpOf('music') };
    const rowOf = async (personId: string) => (await made.db.instances.getAppAccounts()).find((row) => row.personId === personId);
    const recorded = async () => (await made.db.infrastructure.getDeployments()).find((one) => one.id === 'music')!;
    return { ...made, asked, wrong, during, reach, rowOf, recorded };
  }

  it('is registered at root under Koala\'s own path on its address, so it can be shared, and its sign-in is set up in it once', async () => {
    const { service, clients, asked, reach, recorded } = await music({ appAdminPassword: '' });
    const synced = await service.syncHosts('music');
    expect(synced).toMatchObject({ synced: true, needsConfigSync: true });
    expect(clients.create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'app-sso', appType: ACCOUNT_APP, hosts: ['https://shop.bo.koala.app', 'https://shop-bo.koala.app', 'http://shop.localhost:8080'] }));
    await service.applyAfterReady('music', made(synced.ensured).bundle, { exec: noCommands, at: reach.at });
    expect(asked).toEqual(['take over holding no password']);
    expect((await recorded()).appAdminPassword).toBe('music-admin');
    expect(await service.syncHosts('music')).toMatchObject({ synced: true, needsConfigSync: false });
  });

  it('hands someone over with a session in the account it keeps for them, as the role they hold there, their password sealed', async () => {
    const { service, asked, reach, rowOf } = await music();
    expect(await service.handOver('music', sharedWith('cy'), reach)).toEqual({ set: { token: 'token-of-cy' }, clear: [] });
    await service.handOver('music', { sub: 'u1', email: 'owner@example.com', claimsAt: 1_000, claims: [] }, reach);
    await service.handOver('music', sharedWith('cy', 2_000, 'admin'), reach);
    expect(asked).toEqual([
      'hand over as user cy@example.com with music-admin, holding no account and no password',
      'hand over as admin owner@example.com with music-admin, holding no account and no password',
      'hand over as admin cy@example.com with music-admin, holding id-of-cy and password-1',
    ]);
    const { account, password } = (await rowOf('cy'))!;
    expect(account).toBe('id-of-cy');
    expect(looksEncrypted(password!)).toBe(true);
    expect(decryptValue(password!, key)).toBe('password-1');
  });

  it('makes no account and hands nobody over as they sign in to the Koala, only as they open the app', async () => {
    const { service, asked, reach, rowOf } = await music();
    await service.admitted(sharedWith('cy'), reach.at);
    expect(asked).toEqual([]);
    expect(await rowOf('cy')).toBeUndefined();
  });

  it('refuses someone it is not shared with, and anything that is not such an app', async () => {
    const { service, asked, reach } = await music();
    await expect(service.handOver('music', { ...sharedWith('dee'), claims: [] }, reach)).rejects.toThrow('music is not shared with you');
    await expect(service.handOver('gone', sharedWith('cy'), reach)).rejects.toThrow('Koala signs nobody in to this app itself');
    expect(asked).toEqual([]);
  });

  it('hands people over one at a time, so two first sign-ins at once make one account', async () => {
    const { service, asked, during, reach } = await music();
    let going = 0;
    let most = 0;
    during.do = async () => {
      going += 1;
      most = Math.max(most, going);
      await new Promise((resolve) => { setImmediate(resolve); });
      going -= 1;
    };
    await Promise.all([service.handOver('music', sharedWith('cy'), reach), service.handOver('music', sharedWith('cy'), reach)]);
    expect(most).toBe(1);
    expect(asked[1]).toBe('hand over as user cy@example.com with music-admin, holding id-of-cy and password-1');
  });

  it('ends what someone had there when their access ends, forgets the password, and never hands them over on what they were allowed before', async () => {
    const { service, asked, reach, rowOf } = await music();
    await service.handOver('music', sharedWith('cy', 1_000), reach);
    asked.length = 0;
    await service.revoked({ personId: 'cy', because: 'removed-from-app', appId: 'music', at: at(2_000) }, reach);
    expect(asked).toEqual([
      'disable cy@example.com with music-admin, holding id-of-cy and password-1',
      'end cy@example.com with music-admin, holding id-of-cy and password-1',
    ]);
    expect(await rowOf('cy')).toMatchObject({ account: 'id-of-cy' });
    expect(await rowOf('cy')).not.toHaveProperty('password');
    asked.length = 0;
    await expect(service.handOver('music', sharedWith('cy', 1_500), reach)).rejects.toThrow('what you may do there changed since you signed in to Koala; sign in again');
    expect(asked).toEqual([]);
    await service.handOver('music', sharedWith('cy', 3_000), reach);
    expect(asked).toEqual(['hand over as user cy@example.com with music-admin, holding id-of-cy and no password']);
  });

  it('ends someone\'s sessions there when their role is lowered or they sign out everywhere, and lets them in again only as they open it', async () => {
    const { service, asked, reach } = await music();
    await service.handOver('music', sharedWith('cy', 1_000, 'admin'), reach);
    asked.length = 0;
    await service.revoked({ personId: 'cy', because: 'app-role-lowered', appId: 'music', at: at(2_000) }, reach);
    await service.revoked({ personId: 'cy', because: 'signed-out-everywhere', at: at(3_000) }, reach);
    expect(asked).toEqual(['end cy@example.com with music-admin, holding id-of-cy and password-1', 'end cy@example.com with music-admin, holding id-of-cy and no password']);
    expect(await service.appsLeft()).toEqual([]);
  });

  it('removes the account with the person, and asks nothing of the app about someone Koala made no account for', async () => {
    const { service, asked, reach, rowOf } = await music();
    await service.handOver('music', sharedWith('cy'), reach);
    asked.length = 0;
    await service.revoked({ personId: 'dee', because: 'account-removed', at: at(2_000) }, reach);
    await service.revoked({ personId: 'cy', because: 'account-removed', at: at(2_000) }, reach);
    expect(asked).toEqual(['remove cy@example.com with music-admin, holding id-of-cy and password-1']);
    const row = await rowOf('cy');
    expect(row).not.toHaveProperty('account');
    expect(row).not.toHaveProperty('password');
  });

  it('finishes what is still owed to someone\'s older sessions there before handing them over again, and does not hand them over while it cannot', async () => {
    const { service, asked, wrong, reach } = await music();
    await service.handOver('music', sharedWith('cy', 1_000), reach);
    wrong.why = 'its machine is off';
    await expect(service.revoked({ personId: 'cy', because: 'removed-from-app', appId: 'music', at: at(2_000) }, reach)).rejects.toThrow('music: its machine is off');
    asked.length = 0;
    await expect(service.handOver('music', sharedWith('cy', 3_000), reach)).rejects.toThrow('your earlier sessions there could not be ended: its machine is off');
    expect(asked).toEqual(['end cy@example.com with music-admin, holding id-of-cy and password-1']);
    wrong.why = undefined;
    asked.length = 0;
    await service.handOver('music', sharedWith('cy', 3_000), reach);
    expect(asked.map((one) => one.split(' ')[0])).toEqual(['end', 'hand']);
  });

  it('shows on the app\'s page that someone could not be handed over, until they are', async () => {
    const { service, wrong, reach, recorded } = await music();
    wrong.why = 'it refused';
    await expect(service.handOver('music', sharedWith('cy'), reach)).rejects.toThrow('it refused');
    expect((await recorded()).accountsUndone).toBe('cy@example.com could not be signed in to music: it refused');
    expect(await service.appsLeft()).toEqual([]);
    wrong.why = undefined;
    await service.handOver('music', sharedWith('cy'), reach);
    expect(await recorded()).toMatchObject({ accountsUndone: '', signInStatus: 'applied' });
  });

  it('keeps the login of an app that has accounts Koala did not make, holds no administrator of it, and does nothing to anyone there', async () => {
    const { service, asked, wrong, reach, recorded } = await music({ appAdminPassword: '' });
    wrong.theirs = true;
    const { bundle } = made(await service.ensure('music'));
    await expect(service.applyAfterReady('music', bundle, { exec: noCommands, at: reach.at })).rejects.toThrow('it keeps them and its own login');
    expect(await recorded()).toMatchObject({ keepsOwnLogin: true, appAdminPassword: '' });
    asked.length = 0;
    await service.revoked({ personId: 'cy', because: 'account-removed', at: at(2_000) }, reach);
    await expect(service.handOver('music', sharedWith('cy'), reach)).rejects.toThrow('Koala signs nobody in to this app itself');
    expect(asked).toEqual([]);
    wrong.theirs = false;
    await service.applyAfterReady('music', bundle, { exec: noCommands, at: reach.at });
    expect(await recorded()).toMatchObject({ keepsOwnLogin: false, appAdminPassword: 'music-admin' });
  });

  it('forgets everyone\'s passwords there with the app', async () => {
    const { db, service, reach } = await music();
    await service.handOver('music', sharedWith('cy'), reach);
    await service.revoke('music');
    expect(await db.instances.getAppAccounts()).toEqual([]);
  });
});

describe('signing a person in to the project a release brings up', () => {
  const project = (over: Partial<DeploymentMetadata> = {}) => dep({ id: 'dep-p', appType: 'odoo-project', gitappProjectId: 'p1', ...over });

  it('hands the release the Secret to write, a checksum of it, and the commands to run in the slot', async () => {
    const { service } = await setupSignIn([project()]);
    const ready = await service.forProject('u1', 'p1');
    if (!('secret' in ready)) throw new Error(`expected a Secret, got ${JSON.stringify(ready)}`);
    expect(ready.secret).toMatchObject({ apiVersion: 'v1', kind: 'Secret', metadata: { name: 'odoo-project-sign-in' }, type: 'Opaque' });
    expect((ready.secret.stringData as Record<string, string>).KOALA_OIDC_CLIENT_SECRET).toBe('secret-1');
    expect(ready.commands).toEqual([['koala-sign-in-setup']]);
    expect(ready.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect((await service.forProject('u1', 'p1') as { checksum: string }).checksum).toBe(ready.checksum);
  });

  it('says it waits for an address when the project has none yet', async () => {
    const { service } = await setupSignIn([project({ isExposedPublicly: false, isExposedLocally: false })]);
    expect(await service.forProject('u1', 'p1')).toEqual({ waiting: 'sign-in through Koala is set up once the project has an address' });
  });

  it('refuses, naming the project, when no deployment of it is recorded for that person', async () => {
    const { service } = await setupSignIn([project()]);
    await expect(service.forProject('u2', 'p1')).rejects.toThrow('project p1 has no deployment recorded for its owner, so sign-in cannot be set up for it');
  });

  it('records what happened on the project\'s deployment, which its page shows', async () => {
    const { db, service } = await setupSignIn([project()]);
    await service.recordForProject('u1', 'p1', { status: 'waiting', why: 'no address' });
    expect((await db.infrastructure.getDeployments()).find((entry) => entry.id === 'dep-p')).toMatchObject({ signInStatus: 'waiting', signInReason: 'no address' });
  });
});
