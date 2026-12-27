import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODEL_CACHES,
  MACHINE_MODELS_CHANGED,
  MACHINE_MODELS_LIST,
  MACHINE_MODELS_REMOVE,
  MODEL_CACHE_ROOT,
  modelSourceIn,
  modelSourceOf,
  validateCacheName,
  validateModelFolder,
} from './downloaded-models.js';

describe('which model a downloaded folder holds', () => {
  it('reads the repository, revision and file the download wrote down', () => {
    expect(modelSourceIn('{"repo": "Qwen/Qwen3-8B"}')).toEqual({ repo: 'Qwen/Qwen3-8B' });
    expect(modelSourceIn('{"repo": "turboderp/Qwen3-exl3", "revision": "6.0bpw"}')).toEqual({ repo: 'turboderp/Qwen3-exl3', revision: '6.0bpw' });
    expect(modelSourceIn('{"repo": "StillDeadcode/minicpm", "file": "minicpm-iq8r.rad"}')).toEqual({ repo: 'StillDeadcode/minicpm', file: 'minicpm-iq8r.rad' });
  });

  it('names no model for the empty marker an earlier Koala left, one cut short, or one that names no repository', () => {
    for (const marker of ['', '{"repo": "Qwen/Qw', '[]', 'null', '{"repo": ""}', '{"repo": 7}', '{"revision": "main"}']) {
      expect(modelSourceIn(marker), marker).toBeUndefined();
    }
  });

  it('takes no source whose revision or file is not text', () => {
    expect(modelSourceOf({ repo: 'a/b', revision: 3 })).toBeUndefined();
    expect(modelSourceOf({ repo: 'a/b', file: {} })).toBeUndefined();
  });
});

describe('downloaded model path validation', () => {
  it('declares the cache root, default caches and socket events once', () => {
    expect(MODEL_CACHE_ROOT).toBe('/var/lib/rancher');
    expect(DEFAULT_MODEL_CACHES).toEqual(['vllm-model-cache', 'tabbyapi-model-cache', 'radiance-model-cache']);
    expect(MACHINE_MODELS_LIST).toBe('models:list');
    expect(MACHINE_MODELS_REMOVE).toBe('models:remove');
    expect(MACHINE_MODELS_CHANGED).toBe('machine-models-changed');
  });

  it('accepts safe model cache folder names and refuses traversal, separators and k3s', () => {
    expect(validateCacheName('vllm-model-cache')).toBeUndefined();
    expect(validateCacheName('tabbyapi-model-cache')).toBeUndefined();
    expect(validateCacheName('radiance-model-cache')).toBeUndefined();
    expect(validateCacheName('custom.cache_1')).toBeUndefined();

    for (const bad of ['', '   ', 'k3s', 'K3S', '../etc', 'a/b', 'a\\b', 'a..b', '.hidden', null, 42]) {
      expect(validateCacheName(bad), String(bad)).toBeTypeOf('string');
    }
  });

  it('accepts safe model folder names and refuses traversal, separators and marker files', () => {
    expect(validateModelFolder('acme-tiny')).toBeUndefined();
    expect(validateModelFolder('amd-qwen3-8-27b-quark-awq-mxfp4')).toBeUndefined();
    expect(validateModelFolder('acme-tiny--v1')).toBeUndefined();
    expect(validateModelFolder('model_1.5')).toBeUndefined();

    for (const bad of [
      '',
      '.',
      '..',
      '../escape',
      'a/b',
      'a\\b',
      'a..b',
      '.hidden',
      'acme-tiny.complete',
      'acme-tiny.listing',
      'a'.repeat(201),
      undefined,
      123,
    ]) {
      expect(validateModelFolder(bad), String(bad)).toBeTypeOf('string');
    }
  });
});
