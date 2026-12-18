import { describe, it, expect } from 'vitest';
import {
  cannotChat,
  modelNames,
  providerServing,
  sanitizeNamespace,
  providerFromDeployment,
  providerFromEndpoint,
  listProviders,
  routeProvider,
} from './model-registry.js';
import type { DeploymentMetadata, ModelEndpointMetadata } from '../../platform/lib/types.js';

const dep = (over: Partial<DeploymentMetadata> = {}): DeploymentMetadata =>
  ({
    id: 'd1',
    name: 'My Llama',
    clusterId: 'c1',
    strategy: 'native',
    appType: 'vllm',
    status: 'running',
    vllmModel: 'meta-llama/Llama-3.1-8B',
    ...over,
  }) as DeploymentMetadata;

describe('sanitizeNamespace', () => {
  it('matches the derivation AppService uses to CREATE the namespace', () => {
    expect(sanitizeNamespace('My Llama')).toBe('my-llama');
    expect(sanitizeNamespace('Odoo-Production')).toBe('odoo-production');
    expect(sanitizeNamespace('a__b  c')).toBe('a-b-c');
    expect(sanitizeNamespace('-leading-and-trailing-')).toBe('leading-and-trailing');
  });
});

describe('providerFromDeployment', () => {
  it('derives the vLLM service and port from the constructs that create them', () => {
    const p = providerFromDeployment(dep());
    expect(p).toMatchObject({
      namespace: 'my-llama',
      service: 'my-llama-vllm',
      port: 8000,
      kind: 'vllm',
      model: 'meta-llama/Llama-3.1-8B',
    });
  });

  it('derives TabbyAPI on its own port', () => {
    const p = providerFromDeployment(dep({ appType: 'tabbyapi', tabbyModel: 'turboderp/Qwen3' }));
    expect(p).toMatchObject({ service: 'my-llama-tabbyapi', port: 5000, model: 'turboderp/Qwen3' });
  });

  it('derives Radiance on port 8000 with its model, context window, key marker and no chat problem', () => {
    const p = providerFromDeployment(dep({ appType: 'radiance', radianceModel: 'StillDeadcode/minicpm5-2b-iq8r', radianceFile: 'minicpm5-2b-iq8r.rad', radiancePipeline: 'text-generation', radianceMaxModelLen: 131072, radianceGpuCount: 1, radianceApiKey: 'secret-key' }));
    expect(p).toMatchObject({ service: 'my-llama-radiance', port: 8000, kind: 'radiance', sourceLabel: 'Radiance', model: 'StillDeadcode/minicpm5-2b-iq8r', contextTokens: 131072, gpuCount: 1, hasApiKey: true });
    expect(p?.chatProblem).toBeUndefined();
    expect(JSON.stringify(p)).not.toContain('secret-key');
    expect(providerFromDeployment(dep({ appType: 'radiance', radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4', radianceFile: 'qwen3.8-27b-iq4r-v4.rad', radiancePipeline: 'image-text-to-text', radianceMaxModelLen: 226304, radianceGpuCount: 1 }))?.chatProblem).toBeUndefined();
  });

  it('says a Radiance model that does not chat cannot run Koala\'s chats, naming what it does', () => {
    const p = providerFromDeployment(dep({ appType: 'radiance', radianceModel: 'StillDeadcode/radiance-qwen-image-2.1-fp8', radianceFile: 'qwen-image-2.1-fp8.rad', radiancePipeline: 'text-to-image', radianceGpuCount: 1 }));
    expect(p && cannotChat(p)).toBe('My Llama cannot run Koala\'s chats. It does text-to-image, not chat.');
  });

  it('excludes app types that serve no OpenAI-compatible API', () => {
    expect(providerFromDeployment(dep({ appType: 'odoo' }))).toBeUndefined();
    expect(providerFromDeployment(dep({ appType: 'openwebui' }))).toBeUndefined();
  });

  it('excludes endpoints that are not running yet', () => {
    expect(providerFromDeployment(dep({ status: 'deploying' }))).toBeUndefined();
    expect(providerFromDeployment(dep({ status: 'failed' }))).toBeUndefined();
    expect(providerFromDeployment(dep({ status: 'destroying' }))).toBeUndefined();
  });

  it('survives a deployment whose model was never recorded', () => {
    const { vllmModel: _omitted, ...withoutModel } = dep();
    const p = providerFromDeployment(withoutModel as DeploymentMetadata);
    expect(p?.model).toBe('');
    expect(p?.service).toBe('my-llama-vllm');
  });

  it('rejects a name that sanitizes to nothing rather than building "-vllm"', () => {
    expect(providerFromDeployment(dep({ name: '///' }))).toBeUndefined();
  });

  it('picks up a tagged deployment the catalogue does not package', () => {
    const p = providerFromDeployment(dep({
      appType: 'gitapp',
      llmApi: { port: 9000, model: 'my-finetune' },
    }));
    expect(p).toMatchObject({ service: 'my-llama-gitapp', port: 9000, model: 'my-finetune' });
    expect(p?.kind).toBeUndefined();
  });

  it('lets the catalogue WIN over a tag on a known app type', () => {
    const p = providerFromDeployment(dep({ llmApi: { port: 9999, serviceSuffix: 'hijacked' } }));
    expect(p).toMatchObject({ service: 'my-llama-vllm', port: 8000 });
  });

  it('ignores a tag with an unusable port rather than forwarding to it', () => {
    expect(providerFromDeployment(dep({ appType: 'gitapp', llmApi: { port: 0 } }))).toBeUndefined();
  });
});

describe('a model server that cannot run a Koala chat', () => {
  it('says so for vLLM served without tool calling, which every chat sends', () => {
    expect(providerFromDeployment(dep())?.chatProblem).toBe('It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.');
    expect(providerFromDeployment(dep({ vllmToolCallingEnabled: false, vllmToolCallParser: 'hermes' }))?.chatProblem).toBe('It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.');
    expect(providerFromDeployment(dep({ vllmToolCallingEnabled: true }))?.chatProblem).toBe('It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.');
  });

  it('says nothing for vLLM served with a tool call parser', () => {
    expect(providerFromDeployment(dep({ vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' }))?.chatProblem).toBeUndefined();
  });

  it('says so for TabbyAPI with no tool call format, and nothing with one', () => {
    expect(providerFromDeployment(dep({ appType: 'tabbyapi', tabbyModel: 'turboderp/Qwen3-8B-exl3' }))?.chatProblem).toBe('It is served with no tool call format, which every Koala chat uses: pick one in its settings.');
    expect(providerFromDeployment(dep({ appType: 'tabbyapi', tabbyModel: 'turboderp/Qwen3-8B-exl3', tabbyToolFormat: 'qwen3_coder' }))?.chatProblem).toBeUndefined();
  });

  it('says nothing for a registered endpoint, whose tools Koala cannot see', () => {
    expect(providerFromEndpoint({ id: 'e', name: 'OpenRouter · x', baseUrl: 'https://openrouter.ai/api/v1', model: 'x', ownerId: 'u' } as ModelEndpointMetadata).chatProblem).toBeUndefined();
  });
});

describe('listProviders', () => {
  it('keeps only usable endpoints', () => {
    const list = listProviders([
      dep({ id: 'a' }),
      dep({ id: 'b', appType: 'odoo' }),
      dep({ id: 'c', status: 'deploying' }),
      dep({ id: 'd', appType: 'tabbyapi', tabbyModel: 'x' }),
    ]);
    expect(list.map((p) => p.id)).toEqual(['a', 'd']);
  });

  it('returns an empty list rather than throwing when the user has no models', () => {
    expect(listProviders([])).toEqual([]);
  });
});

describe('registered endpoints (any OpenAI-compatible API)', () => {
  const ep = (over: Partial<ModelEndpointMetadata> = {}): ModelEndpointMetadata => ({
    id: 'e1',
    ownerId: 'u1',
    name: 'Laptop Ollama',
    baseUrl: 'http://100.64.0.7:11434/v1',
    createdAt: '2026-08-01T00:00:00Z',
    ...over,
  });

  it('exposes an endpoint as a provider without cluster fields', () => {
    const p = providerFromEndpoint(ep());
    expect(p).toMatchObject({ source: 'endpoint', baseUrl: 'http://100.64.0.7:11434/v1' });
    expect(p.clusterId).toBeUndefined();
    expect(p.service).toBeUndefined();
  });

  it('never leaks the stored key — only whether one exists', () => {
    const p = providerFromEndpoint(ep({ apiKeyEnc: 'encrypted-blob' }));
    expect(p.hasApiKey).toBe(true);
    expect(JSON.stringify(p)).not.toContain('encrypted-blob');
  });

  it('does not filter on status — the platform does not manage this thing and has no live signal', () => {
    expect(providerFromEndpoint(ep())).toBeTruthy();
  });

  it('treats a blank model as "the endpoint default" rather than inventing one', () => {
    expect(providerFromEndpoint(ep()).model).toBe('');
  });

  it('merges both sources into one list', () => {
    const list = listProviders([dep({ id: 'a' })], [ep({ id: 'e1' })]);
    expect(list.map((p) => [p.id, p.source])).toEqual([
      ['a', 'deployment'],
      ['e1', 'endpoint'],
    ]);
  });

  it('works with no endpoints at all, so existing callers are unaffected', () => {
    expect(listProviders([dep({ id: 'a' })]).map((p) => p.id)).toEqual(['a']);
  });
});

describe('routeProvider', () => {
  const providers = listProviders([dep({ id: 'a' }), dep({ id: 'd', name: 'Second' })]);

  it('honours an explicit selection', () => {
    expect(routeProvider(providers, 'd')?.provider.id).toBe('d');
    expect(routeProvider(providers, 'd')?.source).toBe('request');
  });

  it("falls back to the pack's endpoint, not to whichever was listed first", () => {
    expect(routeProvider(providers, undefined, 'd')?.provider.id).toBe('d');
    expect(routeProvider(providers, undefined, 'd')?.source).toBe('pack');
    expect(routeProvider(providers)).toBeUndefined();
  });

  it("falls back to the account's default when neither the request nor the pack names one", () => {
    expect(routeProvider(providers, undefined, undefined, 'd')?.provider.id).toBe('d');
    expect(routeProvider(providers, undefined, undefined, 'd')?.source).toBe('global');
  });

  it('lets a pack pin an engine the account default does not change', () => {
    const routed = routeProvider(providers, undefined, 'a', 'd');
    expect(routed?.provider.id).toBe('a');
    expect(routed?.source).toBe('pack');
  });

  it('lets an explicit request beat both the pack and the account default', () => {
    expect(routeProvider(providers, 'a', 'd', 'd')?.provider.id).toBe('a');
    expect(routeProvider(providers, 'a', 'd', 'd')?.source).toBe('request');
  });

  it('errors rather than falling through when a named endpoint is gone', () => {
    // Falling back to the global here would be the silent substitution §9 exists to prevent.
    expect(routeProvider(providers, undefined, 'deleted', 'd')).toBeUndefined();
    expect(routeProvider(providers, 'deleted', 'a', 'd')).toBeUndefined();
  });

  it('returns undefined for an id the user does not own, rather than silently substituting one', () => {
    expect(routeProvider(providers, 'someone-elses')).toBeUndefined();
  });

  it('returns undefined when there are no providers at all', () => {
    expect(routeProvider([])).toBeUndefined();
    expect(routeProvider([], undefined, undefined, 'd')).toBeUndefined();
  });

  it('matches on the provider id and never on the model it serves', () => {
    const served = listProviders([dep({ id: 'dep-a', vllmModel: 'Qwen3-32B' })]);
    expect(routeProvider(served, 'dep-a')?.provider.model).toBe('Qwen3-32B');
    expect(routeProvider(served, 'Qwen3-32B')).toBeUndefined();
  });
});

describe('the models a person has', () => {
  const providers = [
    { id: 'tabby', name: 'Tabby', source: 'deployment' as const, model: 'qwen/q' },
    { id: 'router', name: 'Router', source: 'endpoint' as const, model: 'qwen/q' },
    { id: 'blank', name: 'Blank', source: 'endpoint' as const, model: '' },
    { id: 'old', name: 'Old', source: 'endpoint' as const, model: 'a/old' },
  ];

  it('names each model once, however many endpoints serve it', () => {
    expect(modelNames(providers)).toEqual(['a/old', 'qwen/q']);
  });

  it('finds an endpoint serving a model, or none', () => {
    expect(providerServing(providers, 'qwen/q')?.id).toBe('tabby');
    expect(providerServing(providers, 'gone/m')).toBeUndefined();
  });
});
