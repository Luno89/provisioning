import { describe, expect, it } from 'vitest';
import { chooseEngine, localModelsSource, localSearchSources, localRunPreset, mergeLocalCandidates } from './local-run.js';

describe('chooseEngine', () => {
  const problemOf = (choice: ReturnType<typeof chooseEngine>): string => ('problem' in choice ? choice.problem : `<runs as ${choice.engine}>`);

  it('runs .rad weights on Radiance, which is AMD-only', () => {
    expect(chooseEngine('amd', 'rad')).toEqual({ engine: 'radiance' });
    expect(problemOf(chooseEngine('nvidia', 'rad'))).toContain('AMD');
  });

  it('runs EXL3 weights on TabbyAPI, which is NVIDIA-only', () => {
    expect(chooseEngine('nvidia', 'exl3')).toEqual({ engine: 'tabbyapi' });
    expect(problemOf(chooseEngine('amd', 'exl3'))).toContain('NVIDIA');
  });

  it('runs plain weights on vLLM on either vendor', () => {
    expect(chooseEngine('nvidia', 'safetensors')).toEqual({ engine: 'vllm' });
    expect(chooseEngine('amd', 'safetensors')).toEqual({ engine: 'vllm' });
  });
});

describe('localSearchSources', () => {
  it('searches the weight formats each vendor can run, preferred first', () => {
    expect(localSearchSources('nvidia')).toEqual([
      { format: 'exl3', engine: 'tabbyapi' },
      { format: 'safetensors', engine: 'vllm' },
    ]);
    expect(localSearchSources('amd')).toEqual([
      { format: 'rad', engine: 'radiance' },
      { format: 'safetensors', engine: 'vllm' },
    ]);
  });
});

describe('mergeLocalCandidates', () => {
  it('keeps the first source for a repo and drops duplicates', () => {
    expect(mergeLocalCandidates([
      { format: 'exl3', engine: 'tabbyapi', results: [{ id: 'org/a', downloads: 1 }, { id: 'org/b', downloads: 2 }] },
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'org/a', downloads: 9 }, { id: 'org/c', downloads: 3 }] },
    ])).toEqual([
      { repo: 'org/a', engine: 'tabbyapi', format: 'exl3', downloads: 1 },
      { repo: 'org/b', engine: 'tabbyapi', format: 'exl3', downloads: 2 },
      { repo: 'org/c', engine: 'vllm', format: 'safetensors', downloads: 3 },
    ]);
  });

  it('carries likes and pipeline through when a source has them', () => {
    expect(mergeLocalCandidates([
      { format: 'rad', engine: 'radiance', results: [{ id: 'org/a', likes: 4, pipeline: 'text-generation' }] },
    ])).toEqual([{ repo: 'org/a', engine: 'radiance', format: 'rad', likes: 4, pipeline: 'text-generation' }]);
  });

  it('counts the same weights once, by their on-disk folder: what is on the machine wins over its catalogue name', () => {
    expect(mergeLocalCandidates([
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'qwen-qwen3-8b', sizeBytes: 16 }], onMachine: true },
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'Qwen/Qwen3-8B', downloads: 9000 }] },
    ])).toEqual([
      { repo: 'qwen-qwen3-8b', engine: 'vllm', format: 'safetensors', sizeBytes: 16, onMachine: true },
    ]);
  });
});

describe('localModelsSource', () => {
  const models = [
    { cache: 'vllm-model-cache', folder: 'qwen-qwen3-8b', sizeBytes: 16, complete: true },
    { cache: 'vllm-model-cache', folder: 'llama-llama3-8b', sizeBytes: 17, complete: false },
    { cache: 'tabbyapi-model-cache', folder: 'turboderp-qwen-exl3', sizeBytes: 8, complete: true },
    { cache: 'radiance-model-cache', folder: 'stilldeadcode-minicpm-rad', sizeBytes: 4, complete: true },
    { cache: 'some-other-cache', folder: 'orphan-model', sizeBytes: 1, complete: true },
  ];

  it('lists the complete weights in caches an NVIDIA GPU runs, one source per engine, marked on the machine', () => {
    expect(localModelsSource(models, 'nvidia', '')).toEqual([
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'qwen-qwen3-8b', sizeBytes: 16 }], onMachine: true },
      { format: 'exl3', engine: 'tabbyapi', results: [{ id: 'turboderp-qwen-exl3', sizeBytes: 8 }], onMachine: true },
    ]);
  });

  it('lists the complete weights in caches an AMD GPU runs', () => {
    expect(localModelsSource(models, 'amd', '')).toEqual([
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'qwen-qwen3-8b', sizeBytes: 16 }], onMachine: true },
      { format: 'rad', engine: 'radiance', results: [{ id: 'stilldeadcode-minicpm-rad', sizeBytes: 4 }], onMachine: true },
    ]);
  });

  it('drops incomplete weights, unknown caches, and whatever the name does not match', () => {
    expect(localModelsSource(models, 'nvidia', 'qwen')).toEqual([
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'qwen-qwen3-8b', sizeBytes: 16 }], onMachine: true },
      { format: 'exl3', engine: 'tabbyapi', results: [{ id: 'turboderp-qwen-exl3', sizeBytes: 8 }], onMachine: true },
    ]);
    expect(localModelsSource(models, 'nvidia', 'nobody')).toEqual([]);
  });
});

describe('localRunPreset', () => {
  it('names a vLLM run with its GPU vendor and tool calling on', () => {
    expect(localRunPreset({ clusterId: 'desk', name: 'Qwen', repo: 'org/qwen', engine: 'vllm', vendor: 'amd' })).toEqual({
      appType: 'vllm', strategy: 'native', clusterId: 'desk', name: 'Qwen',
      vllmModel: 'org/qwen', vllmGpuVendor: 'amd', vllmGpuCount: '1', vllmToolCallingEnabled: true,
    });
  });

  it('names a TabbyAPI run and leaves its variant for the wizard to pick', () => {
    expect(localRunPreset({ clusterId: 'desk', name: 'Qwen', repo: 'turboderp/qwen-exl3', engine: 'tabbyapi', vendor: 'nvidia' })).toEqual({
      appType: 'tabbyapi', strategy: 'native', clusterId: 'desk', name: 'Qwen',
      tabbyModel: 'turboderp/qwen-exl3', tabbyGpuCount: '1',
    });
  });

  it('names a Radiance run and leaves its .rad file for the wizard to pick', () => {
    expect(localRunPreset({ clusterId: 'desk', name: 'MiniCPM', repo: 'StillDeadcode/minicpm', engine: 'radiance', vendor: 'amd' })).toEqual({
      appType: 'radiance', strategy: 'native', clusterId: 'desk', name: 'MiniCPM',
      radianceModel: 'StillDeadcode/minicpm', radianceGpuCount: '1',
    });
  });
});