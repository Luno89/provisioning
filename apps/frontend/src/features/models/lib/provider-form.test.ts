import { describe, expect, it } from 'vitest'
import type { LlmProviderField } from '../../infrastructure'
import { connectRequest, shownFields } from './provider-form'

const field = (key: LlmProviderField['key'], kind: LlmProviderField['kind']): LlmProviderField => ({ key, kind, label: key, placeholder: '', optional: true })
const radiance = [field('machineId', 'machine'), field('port', 'port'), field('baseUrl', 'text'), field('apiKey', 'secret')]
const custom = [field('baseUrl', 'text'), field('apiKey', 'secret'), field('model', 'text')]

describe('the fields a provider asks for', () => {
  it('asks for a port with a picked machine, and for an address without one', () => {
    expect(shownFields(radiance, { machineId: 'gpu-box' }).map((f) => f.key)).toEqual(['machineId', 'port', 'apiKey'])
    expect(shownFields(radiance, {}).map((f) => f.key)).toEqual(['machineId', 'baseUrl', 'apiKey'])
  })

  it('asks for every field of a provider that picks no machine', () => {
    expect(shownFields(custom, {}).map((f) => f.key)).toEqual(['baseUrl', 'apiKey', 'model'])
  })
})

describe('what connecting sends', () => {
  it('sends only the shown fields that were filled in', () => {
    expect(connectRequest('radiance', radiance, { machineId: 'gpu-box', port: '', baseUrl: 'http://left.over', apiKey: 'k' })).toEqual({ provider: 'radiance', machineId: 'gpu-box', apiKey: 'k' })
    expect(connectRequest('radiance', radiance, { baseUrl: 'http://100.64.0.7:8000', port: '9000' })).toEqual({ provider: 'radiance', baseUrl: 'http://100.64.0.7:8000' })
  })
})
