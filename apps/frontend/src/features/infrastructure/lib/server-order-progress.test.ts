import { describe, expect, it } from 'vitest'
import { stillWorking } from './server-order-progress'

describe('when the order page keeps reading the order', () => {
  it('reads while Koala follows the order, and after root is ready until its backups and recovery kit are settled or wait on the person', () => {
    expect(stillWorking({ state: 'dns', recoveryKit: 'none' })).toBe(true)
    expect(stillWorking({ state: 'ready', recoveryKit: 'none', backups: { state: 'making' } })).toBe(true)
    expect(stillWorking({ state: 'ready', recoveryKit: 'none', backups: { state: 'waiting' } })).toBe(false)
    expect(stillWorking({ state: 'ready', recoveryKit: 'none', backups: { state: 'on' } })).toBe(true)
    expect(stillWorking({ state: 'ready', recoveryKit: 'not-downloaded', backups: { state: 'on' } })).toBe(false)
    expect(stillWorking({ state: 'ready', recoveryKit: 'refused', backups: { state: 'refused' } })).toBe(false)
    expect(stillWorking({ state: 'ready', recoveryKit: 'none' })).toBe(false)
    expect(stillWorking({ state: 'failed', recoveryKit: 'none', backups: { state: 'making' } })).toBe(false)
  })

  it('stops reading while a taken-over server waits for the person to run the command, and reads while Koala checks it', () => {
    expect(stillWorking({ state: 'waiting-key', recoveryKit: 'none' })).toBe(false)
    expect(stillWorking({ state: 'checking-server', recoveryKit: 'none' })).toBe(true)
  })
})
