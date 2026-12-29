import { describe, expect, it } from 'vitest';
import type { ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import { askOf } from '../lib/app-jobs.js';
import { appJobArgs, resolveOpenaiApiBaseUrl } from './app-job-args.js';

const dep = (over: Partial<DeploymentMetadata>): DeploymentMetadata => ({ id: 'd', name: 'app', clusterId: 'c1', strategy: 'helm', status: 'running', ...over });

describe('resolveOpenaiApiBaseUrl', () => {
  const vllm = dep({ id: 'v', name: 'My Model', appType: 'vllm' });
  const tabby = dep({ id: 't', name: 'Tabby 1', appType: 'tabbyapi' });
  const radiance = dep({ id: 'r', name: 'Rad 1', appType: 'radiance' });

  it('points Open WebUI and Hermes at the model on the same cluster named, by its in-cluster address', () => {
    expect(resolveOpenaiApiBaseUrl(dep({ appType: 'openwebui', openWebuiTargetId: 'v' }), [vllm])).toBe('http://my-model-vllm.my-model.svc.cluster.local:8000/v1');
    expect(resolveOpenaiApiBaseUrl(dep({ appType: 'hermes', hermesTargetId: 't' }), [tabby])).toBe('http://tabby-1-tabbyapi.tabby-1.svc.cluster.local:5000/v1');
    expect(resolveOpenaiApiBaseUrl(dep({ appType: 'openwebui', openWebuiTargetId: 'r' }), [radiance])).toBe('http://rad-1-radiance.rad-1.svc.cluster.local:8000/v1');
  });

  it('points at nothing when there is no target, it is gone, on another cluster, or not a model server', () => {
    const warn = (resolve: () => string | undefined) => resolve();
    expect(resolveOpenaiApiBaseUrl(dep({ appType: 'openwebui' }), [vllm])).toBeUndefined();
    expect(resolveOpenaiApiBaseUrl(dep({ appType: 'wordpress', openWebuiTargetId: 'v' }), [vllm])).toBeUndefined();
    expect(resolveOpenaiApiBaseUrl(dep({ appType: 'openwebui', openWebuiTargetId: 'missing' }), [vllm])).toBeUndefined();
    expect(resolveOpenaiApiBaseUrl(dep({ appType: 'openwebui', openWebuiTargetId: 'x' }), [dep({ id: 'x', appType: 'wordpress' })])).toBeUndefined();
    expect(warn(() => resolveOpenaiApiBaseUrl(dep({ appType: 'openwebui', openWebuiTargetId: 'v', clusterId: 'other' }), [vllm]))).toBeUndefined();
  });
});

describe('appJobArgs', () => {
  const cluster: ClusterMetadata = { id: 'c1', name: 'desk', machineId: 'desk', status: 'healthy', cacheOwner: { uid: 1000, gid: 1001 } };
  const handed = { clusterId: 'c1', reach: { clusterId: 'c1', kind: 'koala' as const } };

  it('passes the machine\'s cacheOwner into deploy and sync-config jobs for model servers, and never for non-model apps', () => {
    for (const action of ['app-deploy', 'app-sync-config'] as const) {
      for (const appType of ['vllm', 'tabbyapi', 'radiance'] as const) {
        const modelApp = dep({ id: `m-${appType}`, deploymentId: `s-${appType}`, appType });
        const args = appJobArgs(modelApp, askOf(modelApp, action, { at: '2026-12-16T00:00:00Z', logPath: '/logs/a.log' }), { handed, cluster, all: [modelApp] });
        expect(args.modelCacheOwner).toEqual({ uid: 1000, gid: 1001 });
      }
      const shop = dep({ id: 'shop', deploymentId: 's-shop', appType: 'wordpress' });
      const shopArgs = appJobArgs(shop, askOf(shop, action, { at: '2026-12-16T00:00:00Z', logPath: '/logs/s.log' }), { handed, cluster, all: [shop] });
      expect(shopArgs).not.toHaveProperty('modelCacheOwner');
    }
  });

  it('hands deploy and sync-config jobs the GPU picked for Immich, so applying it again keeps it, and no GPU once the pick is the CPU', () => {
    const photos = dep({ id: 'photos', deploymentId: 's-photos', appType: 'immich', gpuResource: 'amd.com/gpu-ai-pro-r9700', immichGpu: 'amd' });
    const onCpu = dep({ ...photos, gpuResource: '', immichGpu: 'none' });
    for (const action of ['app-deploy', 'app-sync-config'] as const) {
      const args = (app: DeploymentMetadata) => appJobArgs(app, askOf(app, action, { at: '2026-12-20T00:00:00Z', logPath: '/logs/p.log' }), { handed, cluster, all: [app] });
      expect(args(photos)).toMatchObject({ immichGpu: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700' });
      expect(args(onCpu)).toMatchObject({ immichGpu: 'none' });
      expect(args(onCpu)).not.toHaveProperty('gpuResource');
    }
  });

  it('says when only an app\'s sign-in is to be brought up to date, and nothing of it otherwise', () => {
    const books = dep({ id: 'books', deploymentId: 's-books', appType: 'audiobookshelf' });
    const args = (given: { signInOnly?: boolean }) => appJobArgs(books, askOf(books, 'app-sync-config', { at: '2026-12-29T00:00:00Z', logPath: '/logs/b.log', ...given }), { handed, cluster, all: [books] });
    expect(args({ signInOnly: true })).toMatchObject({ signInOnly: true });
    expect(args({})).not.toHaveProperty('signInOnly');
  });
});

