import { describe, expect, it } from 'vitest'
import { signsIn } from './app-sign-in'

describe('which apps offer to show the sign-in Koala made', () => {
  it('offers it for every app whose password Koala generates, Odoo\'s administrator included, and for no other', () => {
    expect(['hermes', 'nextcloud', 'minio', 'palworld', 'odoo', 'wordpress', undefined].map(signsIn)).toEqual([true, true, true, true, true, false, false])
  })
})
