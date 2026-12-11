import { describe, it, expect } from 'vitest'
import { apiClientsText } from './api-clients'

describe('saying how many API clients an action revokes', () => {
  it('says none, one and many in words', () => {
    expect(apiClientsText(0)).toBe('This revokes no API clients.')
    expect(apiClientsText(1)).toBe('This revokes 1 API client.')
    expect(apiClientsText(3)).toBe('This revokes 3 API clients.')
  })
})
