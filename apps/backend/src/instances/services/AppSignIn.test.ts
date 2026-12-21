import { describe, expect, it, vi } from 'vitest';
import { generateKey, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { saveBackChannelApp } from '../../infrastructure/testing/back-channel-app.js';
import { AppSignIn, deploymentSignInHosts, type EnsuredAppSignIn } from './AppSignIn.js';
import type { AppApiAdapter, AppHttp } from './app-apis.js';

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
) {
  const db = memoryDatabase();
  await db.accounts.saveUser({ id: 'u1', email: 'owner@example.com' } as never);
  for (const item of deployments) await db.infrastructure.saveDeployment(item);
  const api = {
    setUp: vi.fn<AppApiAdapter['setUp']>(async (_http, _given, _held, keep) => { await keep({ password: 'admin-pw', apiKey: 'api-key-1' }); }),
    removeForGood: vi.fn<AppApiAdapter['removeForGood']>(async () => undefined),
  };
  const service = new AppSignIn({ db, clients, rootUrl: 'https://root.example', dataKey: key, apis: { immich: api } });
  return { db, clients, service, api };
}

const noCommands = async (): Promise<void> => { throw new Error('this app is reached through its API, never a command'); };
const httpOf = (name: string): AppHttp => Object.assign(async () => new Response(name), { app: name });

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

  it('deletes the account of someone removed for good through the app\'s API, with the key Koala holds to it, naming them by the subject root signs them in with', async () => {
    const { db, service, api } = await setupSignIn([dep({ id: 'photos', name: 'photos', appType: 'immich', appApiKey: 'api-key-1' })]);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    const reached: string[] = [];
    await service.revoked({ personId: 'cy', because: 'account-removed', at: '2026-12-20T09:00:00.000Z' }, { exec: noCommands, at: async (app, target) => { reached.push(`${app.id} ${target.service}:${target.port}`); return httpOf('photos'); } });
    expect(reached).toEqual(['photos immich:2283']);
    expect(api.removeForGood).toHaveBeenCalledWith(expect.objectContaining({ app: 'photos' }), 'api-key-1', 'cy');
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
