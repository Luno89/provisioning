import { describe, expect, it, vi } from 'vitest';
import { generateKey, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { saveBackChannelApp } from '../../infrastructure/testing/back-channel-app.js';
import { BUILT_IN_APP_SIGN_IN } from '../../infrastructure/index.js';
import { APP_APIS, type AccountReach, type AppApiAdapter, type AppHttp } from './app-apis.js';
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
      name: 'shop sign-in',
      redirectUris: [],
      createdAt: '2026-12-10T00:00:00.000Z',
      issuer: 'https://root.example/oidc',
      tokenEndpoint: 'https://root.example/oidc/token',
    }),
    updateHosts: vi.fn().mockResolvedValue({ clientId: 'app-sso-1' }),
    revokeForDeployment: vi.fn().mockResolvedValue(undefined),
  },
  apis: Readonly<Record<string, AppApiAdapter>> = {},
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

  it('registers an app-sso client on first ensure, persists credentials, renders the bundle, and updates hosts on re-run', async () => {
    const { clients, service } = await setupSignIn();

    const first = made(await service.ensure('dep-1'));
    expect(first?.created).toBe(true);
    expect(clients.create).toHaveBeenCalledWith({
      deploymentId: 'dep-1',
      kind: 'app-sso',
      name: 'shop sign-in',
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
    const throughApis = Object.entries(BUILT_IN_APP_SIGN_IN).flatMap(([appType, signIn]) => (signIn.method === 'oidc' && signIn.api ? [{ appType, signIn, api: signIn.api }] : []));
    expect(throughApis.map((one) => one.appType).sort()).toEqual(['audiobookshelf', 'immich']);
    for (const { appType, signIn, api } of throughApis) {
      const adapter = APP_APIS[api.adapter];
      expect(adapter, `${appType} names the API "${api.adapter}"`).toBeDefined();
      for (const reach of reaches.filter((one) => signIn.accounts[one] === 'api')) {
        expect(adapter?.[reach], `${appType} says Koala reaches ${reach} through its API`).toBeTypeOf('function');
      }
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
