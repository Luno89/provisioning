import { describe, it, expect } from 'vitest'
import { nextStep, prevStep, isModelApp, hasDatabase, unnamedModel, FIRST_STEP, LAST_STEP } from './steps'
import type { CatalogueEntry } from '../../api/deployments'

const catalogue: CatalogueEntry[] = [
  { id: 'odoo', deploysFromSpec: false, uiDefaults: { hasDatabase: true, pinned: 'Odoo 20.0' } },
  { id: 'wordpress', deploysFromSpec: false, uiDefaults: { hasDatabase: true } },
  { id: 'palworld', deploysFromSpec: false, uiDefaults: { hasDatabase: false } },
  { id: 'vllm', deploysFromSpec: false, uiDefaults: { hasDatabase: false, gpuOnly: true } },
  { id: 'tabbyapi', deploysFromSpec: false, uiDefaults: { hasDatabase: false, gpuOnly: true } },
  { id: 'radiance', deploysFromSpec: false, uiDefaults: { hasDatabase: false, gpuOnly: true, pinned: 'Radiance 2.10.0' } },
]

describe('moving forward', () => {
  it('shows the model step only for apps that serve a model', () => {
    expect(nextStep(2, 'vllm')).toBe(3)
    expect(nextStep(2, 'tabbyapi')).toBe(3)
    expect(nextStep(2, 'radiance')).toBe(3)
    expect(nextStep(2, 'wordpress')).toBe(4)
  })

  it('skips the database step for apps that have no database', () => {
    expect(hasDatabase('wordpress', catalogue)).toBe(true)
    expect(nextStep(4, 'wordpress', false, catalogue)).toBe(5)
    expect(nextStep(4, 'palworld', false, catalogue)).toBe(6)
  })

  it('skips the database step for an app whose build, database included, Koala pins', () => {
    expect(hasDatabase('odoo', catalogue)).toBe(true)
    expect(nextStep(4, 'odoo', false, catalogue)).toBe(6)
    expect(prevStep(6, 'odoo', false, catalogue)).toBe(4)
  })

  it('has no database and no defaults for an app not yet in the catalogue', () => {
    expect(hasDatabase('odoo')).toBe(false)
    expect(nextStep(4, 'odoo')).toBe(6)
  })

  it('stops at the last step', () => {
    expect(nextStep(LAST_STEP, 'odoo')).toBe(LAST_STEP)
  })
})

describe('going back', () => {
  it('retraces the same skips, so Back is not a different path than Next', () => {
    for (const appType of ['vllm', 'tabbyapi', 'radiance', 'wordpress', 'odoo', 'palworld']) {
      let step = FIRST_STEP
      const visited = [step]
      while (step < LAST_STEP) {
        const forward = nextStep(step, appType, false, catalogue)
        expect(prevStep(forward, appType, false, catalogue), `${appType}: ${step} -> ${forward} -> back`).toBe(step)
        step = forward
        visited.push(step)
      }
      expect(visited.at(-1), appType).toBe(LAST_STEP)
    }
  })

  it('stops at the first step', () => {
    expect(prevStep(FIRST_STEP, 'odoo')).toBe(FIRST_STEP)
  })
})

describe('a catalogue app (deploys straight from a stored spec)', () => {
  it('skips straight from step 1 to the confirm step, both directions', () => {
    expect(nextStep(1, 'jellyfin', true)).toBe(LAST_STEP)
    expect(prevStep(LAST_STEP, 'jellyfin', true)).toBe(1)
  })

  it('is unaffected by appType-based skip rules — the flag alone decides', () => {
    expect(nextStep(1, 'vllm', true)).toBe(LAST_STEP)
    expect(nextStep(1, 'odoo', true)).toBe(LAST_STEP)
  })

  it('leaves the default (no flag) behavior exactly as before', () => {
    expect(nextStep(2, 'wordpress')).toBe(4)
    expect(prevStep(4, 'wordpress')).toBe(2)
  })
})

describe('isModelApp', () => {
  it('names the model servers', () => {
    expect(isModelApp('vllm')).toBe(true)
    expect(isModelApp('tabbyapi')).toBe(true)
    expect(isModelApp('radiance')).toBe(true)
    for (const other of ['odoo', 'wordpress', 'openwebui', 'palworld']) {
      expect(isModelApp(other), other).toBe(false)
    }
  })
})

describe('unnamedModel', () => {
  it('names the model server whose model is not named yet, and nothing once it is', () => {
    expect(unnamedModel({ appType: 'vllm', vllmModel: ' ', tabbyModel: 'org/model', radianceModel: '', radianceFile: '' })).toBe('vLLM')
    expect(unnamedModel({ appType: 'tabbyapi', vllmModel: 'org/model', tabbyModel: '', radianceModel: '', radianceFile: '' })).toBe('TabbyAPI')
    expect(unnamedModel({ appType: 'radiance', vllmModel: 'org/model', tabbyModel: 'org/model', radianceModel: '  ', radianceFile: 'm.rad' })).toBe('Radiance')
    expect(unnamedModel({ appType: 'radiance', vllmModel: '', tabbyModel: '', radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4', radianceFile: '' })).toBe('Radiance')
    expect(unnamedModel({ appType: 'radiance', vllmModel: '', tabbyModel: '', radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4', radianceFile: 'qwen3.8-27b-iq4r-v4.rad' })).toBeUndefined()
    expect(unnamedModel({ appType: 'vllm', vllmModel: 'Qwen/Qwen3-8B', tabbyModel: '', radianceModel: '', radianceFile: '' })).toBeUndefined()
    expect(unnamedModel({ appType: 'wordpress', vllmModel: '', tabbyModel: '', radianceModel: '', radianceFile: '' })).toBeUndefined()
  })
})
