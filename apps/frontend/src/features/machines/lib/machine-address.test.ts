import { describe, expect, it } from 'vitest'
import { addMachineHash, machineHash, machineTabOf, machinesHash, rentServerHash } from './machine-address'

describe('the addresses under Machines', () => {
  it('are the list, adding one and renting a server', () => {
    expect(machinesHash()).toBe('#/machines')
    expect(addMachineHash()).toBe('#/machines/add')
    expect(rentServerHash()).toBe('#/machines/rent')
  })
})

describe('a machine\'s address', () => {
  it('is the machine\'s own, with its tab after it, and Overview needs no naming', () => {
    expect(machineHash('desk')).toBe('#/machines/desk')
    expect(machineHash('desk', 'overview')).toBe('#/machines/desk')
    expect(machineHash('desk', 'details')).toBe('#/machines/desk/details')
  })

  it('keeps an id with a slash in it one part of the address', () => {
    expect(machineHash('home/desk', 'agents')).toBe('#/machines/home%2Fdesk/agents')
  })

  it('knows its four tabs by name, and no other', () => {
    expect(['overview', 'agents', 'models', 'details'].map(machineTabOf)).toEqual(['overview', 'agents', 'models', 'details'])
    expect(machineTabOf('logs')).toBeUndefined()
    expect(machineTabOf(undefined)).toBeUndefined()
  })
})
