import { describe, expect, it } from 'vitest';
import { modelDownloadImageOf, modelImageOf, VLLM_VERSION } from './model-images.js';

describe('the image a model app runs, and its model download with it', () => {
  it('is vLLM\'s pinned build for the GPUs it runs on, named by its version, or the version the person picked, latest included', () => {
    expect(VLLM_VERSION).toBe('v0.32.0');
    expect(modelImageOf({ appType: 'vllm', vllmGpuVendor: 'nvidia' })).toBe('vllm/vllm-openai:v0.32.0@sha256:befccf0e7e4089aa23926bb6f887a85c0d46c2a99e6de5c5ffdf5cb7957c5b34');
    expect(modelImageOf({ appType: 'vllm', vllmGpuVendor: 'amd' })).toBe('vllm/vllm-openai-rocm:v0.32.0@sha256:14f6a575e1fb0a580b0f633c09e06f648709d60405b85f6a7ff3f80d49f39905');
    expect(modelImageOf({ appType: 'vllm', vllmGpuVendor: 'amd', webTag: 'v0.32.0' })).toBe('vllm/vllm-openai-rocm:v0.32.0@sha256:14f6a575e1fb0a580b0f633c09e06f648709d60405b85f6a7ff3f80d49f39905');
    expect(modelImageOf({ appType: 'vllm', vllmGpuVendor: 'nvidia', webTag: 'v0.8.0' })).toBe('vllm/vllm-openai:v0.8.0');
    expect(modelImageOf({ appType: 'vllm', vllmGpuVendor: 'nvidia', webTag: 'v0.32.0' })).toBe('vllm/vllm-openai:v0.32.0@sha256:befccf0e7e4089aa23926bb6f887a85c0d46c2a99e6de5c5ffdf5cb7957c5b34');
    expect(modelImageOf({ appType: 'vllm', vllmGpuVendor: 'nvidia', webTag: 'latest' })).toBe('vllm/vllm-openai:latest');
  });

  it('is TabbyAPI\'s pinned build, or the tag the person picked, and none for an app that serves no model', () => {
    expect(modelImageOf({ appType: 'tabbyapi', tabbyImageTag: 'v1.2' })).toBe('ghcr.io/theroyallab/tabbyapi:v1.2');
    expect(modelImageOf({ appType: 'tabbyapi', tabbyImageTag: '' })).toBe('ghcr.io/theroyallab/tabbyapi@sha256:6c21534292cc4d1393ab3e39e843f7949d01ddadeea051984db09367e328d1d7');
    expect(modelImageOf({ appType: 'tabbyapi' })).toBe('ghcr.io/theroyallab/tabbyapi@sha256:6c21534292cc4d1393ab3e39e843f7949d01ddadeea051984db09367e328d1d7');
    expect(modelImageOf({ appType: 'wordpress' })).toBeUndefined();
  });

  it('is Radiance\'s pinned release, named by its version and digest', () => {
    expect(modelImageOf({ appType: 'radiance' })).toBe('stilldeadcode/radiance:2.10.0@sha256:b2faff5c248335e575bbbec60327ccfa6848bce42ab2f016a3abe58795acfa44');
  });
});

describe('the image a model\'s download runs in', () => {
  it('is the server\'s own for vLLM and TabbyAPI, and for Radiance, whose image holds no Python, the pinned Python image', () => {
    expect(modelDownloadImageOf({ appType: 'vllm', vllmGpuVendor: 'amd' })).toBe(modelImageOf({ appType: 'vllm', vllmGpuVendor: 'amd' }));
    expect(modelDownloadImageOf({ appType: 'tabbyapi' })).toBe(modelImageOf({ appType: 'tabbyapi' }));
    expect(modelDownloadImageOf({ appType: 'radiance' })).toBe('python:3.13.11-slim@sha256:2b9c9803c6a287cafa0a8c917211dddd23dcd2016f049690ee5219f5d3f1636e');
    expect(modelDownloadImageOf({ appType: 'wordpress' })).toBeUndefined();
  });
});
