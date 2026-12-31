import { describe, expect, it } from 'vitest'
import { modelsHash, runModelHash } from './models-address'

describe('where Models is', () => {
  it('is a place of its own', () => {
    expect(modelsHash()).toBe('#/models')
  })

  it('runs a model on a page of its own, on the machine named when one is', () => {
    expect(runModelHash()).toBe('#/models/run')
    expect(runModelHash('machine-desk')).toBe('#/models/run/machine-desk')
    expect(runModelHash('a b')).toBe('#/models/run/a%20b')
  })
})
