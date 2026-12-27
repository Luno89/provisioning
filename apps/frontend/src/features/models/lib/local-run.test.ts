import { describe, expect, it } from 'vitest'
import { engineLabel, localRunName, needsVariant, presetForCandidate, vendorsOf } from './local-run'

describe('vendorsOf', () => {
  it('lists only vendors with a running GPU, in NVIDIA then AMD order', () => {
    expect(vendorsOf({ gpus: [
      { vendor: 'amd', model: 'MI300', memoryMiB: 1, count: 1, runtime: true },
      { vendor: 'nvidia', model: 'H100', memoryMiB: 1, count: 2, runtime: true },
      { vendor: 'nvidia', model: 'RTX', memoryMiB: 1, count: 1, runtime: false },
    ] })).toEqual(['nvidia', 'amd'])
    expect(vendorsOf({ gpus: [{ vendor: 'nvidia', model: 'RTX', memoryMiB: 1, count: 1, runtime: false }] })).toEqual([])
    expect(vendorsOf({})).toEqual([])
  })
})

describe('presetForCandidate', () => {
  it('presets a vLLM run with tool calling on, so it can be deployed without the wizard', () => {
    expect(presetForCandidate({ repo: 'org/Qwen3-8B', engine: 'vllm', format: 'safetensors' }, 'desk', 'amd')).toEqual({
      appType: 'vllm', strategy: 'native', clusterId: 'desk', name: 'Qwen3-8B',
      vllmModel: 'org/Qwen3-8B', vllmGpuVendor: 'amd', vllmGpuCount: '1', vllmToolCallingEnabled: true,
    })
    expect(needsVariant('vllm')).toBe(false)
  })

  it('presets TabbyAPI and Radiance runs for the wizard to finish picking a variant', () => {
    expect(presetForCandidate({ repo: 'turboderp/qwen-exl3', engine: 'tabbyapi', format: 'exl3' }, 'desk', 'nvidia')).toMatchObject({
      appType: 'tabbyapi', tabbyModel: 'turboderp/qwen-exl3', tabbyGpuCount: '1',
    })
    expect(presetForCandidate({ repo: 'StillDeadcode/minicpm', engine: 'radiance', format: 'rad' }, 'desk', 'amd')).toMatchObject({
      appType: 'radiance', radianceModel: 'StillDeadcode/minicpm', radianceGpuCount: '1',
    })
    expect(needsVariant('tabbyapi')).toBe(true)
    expect(needsVariant('radiance')).toBe(true)
  })
})

describe('labels', () => {
  it('names a run after the model, and the engine only as a secondary fact', () => {
    expect(localRunName('org/Qwen3-8B')).toBe('Qwen3-8B')
    expect(localRunName('Qwen3-8B')).toBe('Qwen3-8B')
    expect(engineLabel('vllm')).toBe('vLLM')
    expect(engineLabel('tabbyapi')).toBe('TabbyAPI')
    expect(engineLabel('radiance')).toBe('Radiance')
  })
})