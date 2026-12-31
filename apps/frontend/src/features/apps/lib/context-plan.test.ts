import { describe, expect, it } from 'vitest'
import { contextLimit, contextPlaceholder, contextRefused, planAskOf, planBodyOf } from './context-plan'
import { EMPTY_WIZARD_DATA } from './wizard-defaults'
import type { DeployPlan } from '../api/deployments'

const plan = (context: DeployPlan['context']): DeployPlan => ({ toolParser: undefined, context }) as DeployPlan

describe('the plan the wizard asks for', () => {
  it('asks for a Radiance plan only once both the model and its .rad file are picked, without the context typed', () => {
    const radiance = { ...EMPTY_WIZARD_DATA, appType: 'radiance', clusterId: 'radeon', radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4', radianceMaxModelLen: '4096' }
    expect(planAskOf(radiance)).toBe('')
    const body = planBodyOf(planAskOf({ ...radiance, radianceFile: 'qwen3.8-27b-iq4r-v4.rad' }))
    expect(body).toMatchObject({ appType: 'radiance', radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4', radianceFile: 'qwen3.8-27b-iq4r-v4.rad' })
    expect(body).not.toHaveProperty('radianceMaxModelLen')
  })
})

describe('what the wizard makes of the plan', () => {
  it('offers the largest context that fits for a chat model', () => {
    const chat = plan({ fits: true, maxContext: 131072, reason: 'fits' })
    expect(contextLimit(chat)).toBe(131072)
    expect(contextPlaceholder(chat, 'e.g. 32768')).toBe('131072, the most that fits')
    expect(contextRefused(chat)).toBe(false)
  })

  it('offers no context for a model that fits its GPUs and does not chat, and is not refused', () => {
    const image = plan({ fits: true, noContext: true, reason: 'It does text-to-image, not chat, so it has no context to plan.' })
    expect(contextLimit(image)).toBeUndefined()
    expect(contextPlaceholder(image, 'e.g. 32768')).toBe('e.g. 32768')
    expect(contextRefused(image)).toBe(false)
    expect(contextRefused(plan({ fits: false, reason: 'does not fit' }))).toBe(true)
  })
})
