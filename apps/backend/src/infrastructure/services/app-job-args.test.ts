import { describe, expect, it } from 'vitest';
import type { DeploymentMetadata } from '../../platform/index.js';
import { resolveOpenaiApiBaseUrl } from './app-job-args.js';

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

