import { describe, expect, it } from 'vitest';
import { chooseEngine, localModelsSource, localSearchSources, mergeLocalCandidates } from './local-run.js';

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

  it('counts the same weights once: what is on the machine wins over the catalogue listing it, under its own name', () => {
    expect(mergeLocalCandidates([
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'Qwen/Qwen3-8B', sizeBytes: 16 }], onMachine: true },
      { format: 'safetensors', engine: 'vllm', results: [{ id: 'Qwen/Qwen3-8B', downloads: 9000 }] },
    ])).toEqual([
      { repo: 'Qwen/Qwen3-8B', engine: 'vllm', format: 'safetensors', sizeBytes: 16, onMachine: true },
    ]);
  });

  it('offers a kept variant beside its repository, whose other variants still can be picked', () => {
    expect(mergeLocalCandidates([
      { format: 'exl3', engine: 'tabbyapi', results: [{ id: 'turboderp/qwen', revision: '6.0bpw', sizeBytes: 8 }], onMachine: true },
      { format: 'rad', engine: 'radiance', results: [{ id: 'StillDeadcode/minicpm', file: 'iq8r.rad', sizeBytes: 4 }], onMachine: true },
      { format: 'exl3', engine: 'tabbyapi', results: [{ id: 'turboderp/qwen', downloads: 9 }] },
    ])).toEqual([
      { repo: 'turboderp/qwen', revision: '6.0bpw', engine: 'tabbyapi', format: 'exl3', sizeBytes: 8, onMachine: true },
      { repo: 'StillDeadcode/minicpm', file: 'iq8r.rad', engine: 'radiance', format: 'rad', sizeBytes: 4, onMachine: true },
      { repo: 'turboderp/qwen', engine: 'tabbyapi', format: 'exl3', downloads: 9 },
    ]);
  });
});

describe('localModelsSource', () => {
  const qwen = { cache: 'vllm-model-cache', folder: 'qwen-qwen3-8b', sizeBytes: 16, complete: true, source: { repo: 'Qwen/Qwen3-8B' } };
  const models = [
    qwen,
    { cache: 'vllm-model-cache', folder: 'llama-llama3-8b', sizeBytes: 17, complete: false, source: { repo: 'llama/llama3-8b' } },
    { cache: 'tabbyapi-model-cache', folder: 'turboderp-qwen-exl3-6-0bpw', sizeBytes: 8, complete: true, source: { repo: 'turboderp/qwen-exl3', revision: '6.0bpw' } },
    { cache: 'radiance-model-cache', folder: 'stilldeadcode-minicpm-iq8r-rad', sizeBytes: 4, complete: true, source: { repo: 'StillDeadcode/minicpm', file: 'iq8r.rad' } },
    { cache: 'some-other-cache', folder: 'orphan-model', sizeBytes: 1, complete: true, source: { repo: 'orphan/model' } },
  ];
  const onVllm = { format: 'safetensors', engine: 'vllm', results: [{ id: 'Qwen/Qwen3-8B', sizeBytes: 16 }], onMachine: true };
  const onTabby = { format: 'exl3', engine: 'tabbyapi', results: [{ id: 'turboderp/qwen-exl3', revision: '6.0bpw', sizeBytes: 8 }], onMachine: true };

  it('lists the complete weights in caches an NVIDIA GPU runs, one source per engine, each under its repository with its revision', () => {
    expect(localModelsSource(models, 'nvidia', '', [])).toEqual({ sources: [onVllm, onTabby], unnamed: [] });
  });

  it('lists the complete weights in caches an AMD GPU runs, a .rad model with its file', () => {
    expect(localModelsSource(models, 'amd', '', [])).toEqual({
      sources: [onVllm, { format: 'rad', engine: 'radiance', results: [{ id: 'StillDeadcode/minicpm', file: 'iq8r.rad', sizeBytes: 4 }], onMachine: true }],
      unnamed: [],
    });
  });

  it('drops incomplete weights, unknown caches, and whatever the name does not match, however the name is typed', () => {
    expect(localModelsSource(models, 'nvidia', 'qwen', [])).toEqual({ sources: [onVllm, onTabby], unnamed: [] });
    expect(localModelsSource(models, 'nvidia', 'Qwen/Qwen3-8B', [])).toEqual({ sources: [onVllm], unnamed: [] });
    expect(localModelsSource(models, 'nvidia', 'nobody', [])).toEqual({ sources: [], unnamed: [] });
  });

  it('never offers weights whose model nothing recorded under their folder\'s name: it lists them apart', () => {
    const { source: _unrecorded, ...unknown } = qwen;
    expect(localModelsSource([unknown], 'nvidia', '', [])).toEqual({ sources: [], unnamed: [{ folder: 'qwen-qwen3-8b', engine: 'vllm', sizeBytes: 16 }] });
    expect(localModelsSource([unknown], 'nvidia', 'llama', [])).toEqual({ sources: [], unnamed: [] });
  });

  it('names such weights by the model the catalogue lists that would be kept in that very folder for that engine', () => {
    const { source: _unrecorded, ...unknown } = qwen;
    const listed = { results: [{ id: 'unsloth/Qwen3-8B' }, { id: 'Qwen/Qwen3-8B', downloads: 9 }] };
    expect(localModelsSource([unknown], 'nvidia', '', [{ format: 'safetensors', engine: 'vllm', ...listed }])).toEqual({ sources: [onVllm], unnamed: [] });
    expect(localModelsSource([unknown], 'nvidia', '', [{ format: 'exl3', engine: 'tabbyapi', ...listed }]).unnamed).toHaveLength(1);
  });
});