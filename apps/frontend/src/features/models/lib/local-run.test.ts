import { describe, expect, it } from 'vitest'
import { appServing, engineLabel, freeRunName, localRunName, needsVariant, presetForCandidate, unsearchedReads, vendorsOf } from './local-run'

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

  it('fills in the variant a machine keeps, which for a TabbyAPI model kept from no named branch is none', () => {
    expect(presetForCandidate({ repo: 'turboderp/qwen', revision: '6.0bpw', engine: 'tabbyapi', format: 'exl3', onMachine: true }, 'desk', 'nvidia')).toMatchObject({ tabbyRevision: '6.0bpw' })
    expect(presetForCandidate({ repo: 'turboderp/qwen', engine: 'tabbyapi', format: 'exl3', onMachine: true }, 'desk', 'nvidia')).toMatchObject({ tabbyRevision: '' })
    expect(presetForCandidate({ repo: 'turboderp/qwen', engine: 'tabbyapi', format: 'exl3' }, 'desk', 'nvidia')).not.toHaveProperty('tabbyRevision')
    expect(presetForCandidate({ repo: 'StillDeadcode/minicpm', file: 'iq8r.rad', engine: 'radiance', format: 'rad', onMachine: true }, 'desk', 'amd')).toMatchObject({ radianceFile: 'iq8r.rad' })
  })

  it('takes the name it is given', () => {
    expect(presetForCandidate({ repo: 'org/Qwen3-8B', engine: 'vllm', format: 'safetensors' }, 'desk', 'amd', 'org-Qwen3-8B').name).toBe('org-Qwen3-8B')
  })
})

describe('freeRunName', () => {
  it('is the model\'s own name, its publisher\'s before it when an app has that, and a number after it when an app has that too', () => {
    expect(freeRunName('unsloth/Qwen3-8B', [])).toBe('Qwen3-8B')
    expect(freeRunName('unsloth/Qwen3-8B', ['Qwen3-8B'])).toBe('unsloth-Qwen3-8B')
    expect(freeRunName('unsloth/Qwen3-8B', ['Qwen3-8B', 'unsloth-Qwen3-8B', 'unsloth-Qwen3-8B-2'])).toBe('unsloth-Qwen3-8B-3')
  })
})

describe('appServing', () => {
  const serving = { name: 'house', clusterId: 'machine-desk', appType: 'tabbyapi', tabbyModel: 'turboderp/qwen', tabbyRevision: '6.0bpw' }
  const wanted = { repo: 'turboderp/qwen', revision: '6.0bpw', engine: 'tabbyapi' as const, format: 'exl3' as const }

  it('is the app on that machine serving those very weights', () => {
    expect(appServing(wanted, 'machine-desk', [serving])).toBe(serving)
    const rad = { name: 'mini', clusterId: 'machine-desk', appType: 'radiance', radianceModel: 'a/b', radianceFile: 'c.rad' }
    expect(appServing({ repo: 'a/b', file: 'c.rad', engine: 'radiance', format: 'rad' }, 'machine-desk', [serving, rad])).toBe(rad)
  })

  it('is none for another machine, engine, model or variant', () => {
    expect(appServing(wanted, 'machine-rig', [serving])).toBeUndefined()
    expect(appServing({ ...wanted, engine: 'vllm' }, 'machine-desk', [serving])).toBeUndefined()
    expect(appServing({ ...wanted, repo: 'someone/qwen' }, 'machine-desk', [serving])).toBeUndefined()
    expect(appServing({ ...wanted, revision: '4.0bpw' }, 'machine-desk', [serving])).toBeUndefined()
  })
})

describe('unsearchedReads', () => {
  it('groups the engines whose search failed for one reason, and keeps other reasons apart', () => {
    expect(unsearchedReads([{ engine: 'radiance', problem: 'down' }, { engine: 'vllm', problem: 'down' }])).toEqual([{ what: 'Radiance and vLLM models on Hugging Face', problem: 'down' }])
    expect(unsearchedReads([{ engine: 'tabbyapi', problem: 'gone' }, { engine: 'vllm', problem: 'down' }])).toEqual([
      { what: 'TabbyAPI models on Hugging Face', problem: 'gone' },
      { what: 'vLLM models on Hugging Face', problem: 'down' },
    ])
    expect(unsearchedReads([])).toEqual([])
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