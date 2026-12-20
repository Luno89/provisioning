import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ClusterAccess, Reach, SignInBundle } from '../infrastructure/index.js';
import {
  ApplyAppSignInActivity, EnsureAppSignInActivity, RevokeAppClientsActivity, type AppSignInService,
} from './AppSignInActivities.js';

const reach: Reach = { clusterId: 'c1', kind: 'koala' };

const bundle: SignInBundle = {
  secretName: 'odoo-sign-in',
  secretData: {},
  env: [],
  mounts: [],
  afterReady: [{ kind: 'exec', container: 'odoo', command: ['koala-sign-in-setup'] }],
};

describe('AppSignInActivities', () => {
  it('returns the rendered sign-in bundle when EnsureAppSignInActivity ensures an OIDC app', async () => {
    const signIn = mock<AppSignInService>();
    signIn.ensure.mockResolvedValue({ bundle, spec: {} as never, hosts: ['https://shop.me.example'], clientId: 'c1', created: true });
    expect(await EnsureAppSignInActivity({ deploymentRecordId: 'dep-1' }, signIn)).toEqual({ bundle });
    expect(await EnsureAppSignInActivity({}, signIn)).toEqual({});
  });

  it('records that an app with no address waits for one, and hands no bundle on', async () => {
    const signIn = mock<AppSignInService>();
    signIn.ensure.mockResolvedValue({ waiting: 'sign-in through Koala is set up once the app has an address' });
    expect(await EnsureAppSignInActivity({ deploymentRecordId: 'dep-1' }, signIn)).toEqual({});
    expect(signIn.recordApplied).toHaveBeenCalledWith('dep-1', { status: 'waiting', why: 'sign-in through Koala is set up once the app has an address' });
  });

  it('runs nothing in an app that did not come up, and records why sign-in was not set up', async () => {
    const access = mock<ClusterAccess>();
    const signIn = mock<AppSignInService>();
    await ApplyAppSignInActivity({ deploymentRecordId: 'dep-1', namespace: 'shop', clusterId: 'c1', reach, bundle, notUp: 'CrashLoopBackOff' }, { access, appHttp: vi.fn() }, signIn);
    expect(access.kubectl).not.toHaveBeenCalled();
    expect(signIn.applyAfterReady).not.toHaveBeenCalled();
    expect(signIn.recordApplied).toHaveBeenCalledWith('dep-1', { status: 'failed', error: 'the app did not come up, so sign-in was not set up in it: CrashLoopBackOff' });
  });

  it('runs each afterReady command in the running pod of its container and records applied state', async () => {
    const access = mock<ClusterAccess>();
    access.kubectl.mockImplementation(async (_target, args) => {
      if (args[0] === 'get') {
        return JSON.stringify({
          items: [{
            metadata: { name: 'shop-odoo-7f8a' },
            spec: { containers: [{ name: 'odoo' }] },
            status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
          }],
        });
      }
      return '';
    });
    const signIn = mock<AppSignInService>();
    signIn.applyAfterReady.mockImplementation(async (deploymentId, b, run) => {
      expect(deploymentId).toBe('dep-1');
      const step = b.afterReady[0]!;
      if (step.kind === 'exec') await run.exec(step.container, step.command);
    });
    await ApplyAppSignInActivity({ deploymentRecordId: 'dep-1', namespace: 'shop', clusterId: 'c1', reach, bundle }, { access, appHttp: vi.fn() }, signIn);
    expect(access.kubectl).toHaveBeenCalledWith(reach, ['exec', '-n', 'shop', 'shop-odoo-7f8a', '-c', 'odoo', '--', 'koala-sign-in-setup']);
    expect(signIn.recordApplied.mock.calls).toEqual([['dep-1', { status: 'running' }], ['dep-1', { status: 'applied' }]]);
    expect(signIn.recordApplied.mock.invocationCallOrder[0]).toBeLessThan(access.kubectl.mock.invocationCallOrder[0]!);
  });

  it('records failed state and rethrows when an afterReady exec fails', async () => {
    const access = mock<ClusterAccess>();
    access.kubectl.mockResolvedValue(JSON.stringify({ items: [] }));
    const signIn = mock<AppSignInService>();
    signIn.applyAfterReady.mockImplementation(async (_id, _b, run) => { await run.exec('odoo', ['koala-sign-in-setup']); });
    await expect(
      ApplyAppSignInActivity({ deploymentRecordId: 'dep-1', namespace: 'shop', clusterId: 'c1', reach, bundle }, { access, appHttp: vi.fn() }, signIn),
    ).rejects.toThrow(/no running pod with container "odoo"/);
    expect(signIn.recordApplied).toHaveBeenCalledWith('dep-1', expect.objectContaining({ status: 'failed' }));
  });

  it('reaches an app set up through its own API at its Service in the app\'s namespace on its cluster, and records applied state', async () => {
    const access = mock<ClusterAccess>();
    const reached = async () => new Response('{}');
    const appHttp = vi.fn().mockResolvedValue(reached);
    const api = { adapter: 'audiobookshelf', service: 'audiobookshelf', port: 80 };
    const signIn = mock<AppSignInService>();
    signIn.applyAfterReady.mockImplementation(async (_id, _b, run) => {
      expect(await run.at(api)).toBe(reached);
    });
    const throughApi: SignInBundle = { ...bundle, afterReady: [{ kind: 'api', api, given: { issuer: 'https://root.example/oidc', clientId: 'c', clientSecret: 's', roleClaim: 'groups' } }] };
    await ApplyAppSignInActivity({ deploymentRecordId: 'dep-1', namespace: 'books', clusterId: 'c1', reach, bundle: throughApi }, { access, appHttp }, signIn);
    expect(appHttp).toHaveBeenCalledWith(reach, 'books', api);
    expect(access.kubectl).not.toHaveBeenCalled();
    expect(signIn.recordApplied.mock.calls).toEqual([['dep-1', { status: 'running' }], ['dep-1', { status: 'applied' }]]);
  });

  it('propagates root failures on RevokeAppClientsActivity so Temporal retries instead of swallowing', async () => {
    const signIn = mock<AppSignInService>();
    signIn.revoke.mockRejectedValue(new Error('root down'));
    await expect(RevokeAppClientsActivity({ deploymentRecordId: 'dep-1' }, signIn)).rejects.toThrow('root down');
    expect(vi.mocked(signIn.revoke)).toHaveBeenCalledWith('dep-1');
  });
});
