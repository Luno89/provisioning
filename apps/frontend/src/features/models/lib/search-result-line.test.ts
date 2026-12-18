import { describe, expect, it } from 'vitest'
import { searchResultLine } from './search-result-line'

describe('the line under a model the wizard\'s search found', () => {
  it('names the model, what it does and how often it was downloaded when Hugging Face counts it', () => {
    expect(searchResultLine({ id: 'Qwen/Qwen3-8B', downloads: 12345, pipeline: 'text-generation' })).toBe('Qwen/Qwen3-8B · text-generation · 12,345 downloads')
    expect(searchResultLine({ id: 'turboderp/small', downloads: 9 })).toBe('turboderp/small · 9 downloads')
  })

  it('says when a model was last updated, and claims no download count, for one listed by when it was updated', () => {
    expect(searchResultLine({ id: 'StillDeadcode/minicpm5-2b-iq8r', pipeline: 'text-generation', lastModified: '2026-11-30T09:12:44.000Z' })).toBe('StillDeadcode/minicpm5-2b-iq8r · text-generation · updated 2026-11-30')
  })
})
