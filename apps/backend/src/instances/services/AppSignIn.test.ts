import { describe, expect, it, vi } from 'vitest';
import { generateKey, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { AppSignIn, deploymentSignInHosts } from './AppSignIn.js';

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
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'u1', email: 'owner@example.com' } as never);
    await db.infrastructure.saveDeployment(dep());
    const clients = {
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
    };
    const service = new AppSignIn({ db, clients, rootUrl: 'https://root.example', dataKey: key });

    const first = await service.ensure('dep-1');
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

    const second = await service.ensure('dep-1');
    expect(second?.created).toBe(false);
    expect(clients.create).toHaveBeenCalledTimes(1);
    expect(clients.updateHosts).toHaveBeenCalledWith('app-sso-1', ['https://shop.bo.koala.app', 'https://shop-bo.koala.app', 'http://shop.localhost:8080']);
    expect(second?.bundle).toEqual(first?.bundle);
  });

  it('returns undefined for unexposed or non-OIDC deployments', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'u1', email: 'owner@example.com' } as never);
    await db.infrastructure.saveDeployment(dep({ id: 'unexposed', name: 'unexposed', isExposedPublicly: false, isExposedLocally: false }));
    await db.infrastructure.saveDeployment(dep({ id: 'minio', name: 'minio', appType: 'minio' }));
    const clients = { create: vi.fn(), updateHosts: vi.fn(), revokeForDeployment: vi.fn() };
    const service = new AppSignIn({ db, clients, rootUrl: 'https://root.example', dataKey: key });
    expect(await service.ensure('unexposed')).toBeUndefined();
    expect(await service.ensure('minio')).toBeUndefined();
    expect(clients.create).not.toHaveBeenCalled();
  });

  it('runs afterReady exec steps and propagates errors without swallowing', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'u1', email: 'owner@example.com' } as never);
    await db.infrastructure.saveDeployment(dep());
    const clients = {
      create: vi.fn().mockResolvedValue({ clientId: 'c1', clientSecret: 's1' }),
      updateHosts: vi.fn(),
      revokeForDeployment: vi.fn().mockRejectedValue(new Error('root unreachable')),
    };
    const service = new AppSignIn({ db, clients, rootUrl: 'https://root.example', dataKey: key });
    const ensured = await service.ensure('dep-1');
    const ran: Array<{ container: string; script: string }> = [];
    await service.applyAfterReady(ensured!.bundle, async (container, script) => { ran.push({ container, script }); });
    expect(ran).toHaveLength(1);
    expect(ran[0]!.container).toBe('odoo');
    expect(ran[0]!.script).toContain('koala_oidc');
    await expect(service.revoke('dep-1')).rejects.toThrow('root unreachable');
  });
});
