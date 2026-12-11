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
    signIn.applyAfterReady.mockImplementation(async (b, exec) => {
      await exec('odoo', b.afterReady[0]!.command);
    });
    await ApplyAppSignInActivity({ deploymentRecordId: 'dep-1', namespace: 'shop', clusterId: 'c1', reach, bundle }, { access }, signIn);
    expect(access.kubectl).toHaveBeenCalledWith(reach, ['exec', '-n', 'shop', 'shop-odoo-7f8a', '-c', 'odoo', '--', 'koala-sign-in-setup']);
    expect(signIn.recordApplied).toHaveBeenCalledWith('dep-1', { status: 'applied' });
  });

  it('records failed state and rethrows when an afterReady exec fails', async () => {
    const access = mock<ClusterAccess>();
    access.kubectl.mockResolvedValue(JSON.stringify({ items: [] }));
    const signIn = mock<AppSignInService>();
    signIn.applyAfterReady.mockImplementation(async (_b, exec) => { await exec('odoo', ['koala-sign-in-setup']); });
    await expect(
      ApplyAppSignInActivity({ deploymentRecordId: 'dep-1', namespace: 'shop', clusterId: 'c1', reach, bundle }, { access }, signIn),
    ).rejects.toThrow(/no running pod with container "odoo"/);
    expect(signIn.recordApplied).toHaveBeenCalledWith('dep-1', expect.objectContaining({ status: 'failed' }));
  });

  it('propagates root failures on RevokeAppClientsActivity so Temporal retries instead of swallowing', async () => {
    const signIn = mock<AppSignInService>();
    signIn.revoke.mockRejectedValue(new Error('root down'));
    await expect(RevokeAppClientsActivity({ deploymentRecordId: 'dep-1' }, signIn)).rejects.toThrow('root down');
    expect(vi.mocked(signIn.revoke)).toHaveBeenCalledWith('dep-1');
  });
});
