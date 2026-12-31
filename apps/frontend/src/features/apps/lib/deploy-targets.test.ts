import { describe, expect, it } from 'vitest'
import { deployableTo, reportsGpu, targetLabel } from './deploy-targets'

const RTX = { vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true }

describe('where an app can be deployed', () => {
  it('is a healthy cluster, or a machine\'s own at rest, which the deploy starts', () => {
    expect(deployableTo({ status: 'healthy', machineId: 'desk' })).toBe(true)
    expect(deployableTo({ status: 'stopped', machineId: 'desk' })).toBe(true)
    expect(deployableTo({ status: 'healthy' })).toBe(true)
    expect(deployableTo({ status: 'stopped' })).toBe(false)
    expect(deployableTo({ status: 'offline' })).toBe(false)
  })

  it('takes a deploy to a machine that is offline, saying it deploys once the machine comes online', () => {
    expect(deployableTo({ status: 'offline', machineId: 'desk' })).toBe(true)
    expect(targetLabel({ name: 'desk', machineId: 'desk', status: 'offline' })).toBe('desk (my machine, offline: this deploys when it comes online)')
  })

  it('names a machine as the person\'s own and says a stopped one starts for the deploy', () => {
    expect(targetLabel({ name: 'desk', machineId: 'desk', status: 'stopped' })).toBe('desk (my machine, started when this deploys)')
    expect(targetLabel({ name: 'desk', machineId: 'desk', status: 'healthy' })).toBe('desk (my machine)')
    expect(targetLabel({ name: 'rig', machineId: 'rig', status: 'stopped', gpus: [RTX] })).toBe('rig (my machine, started when this deploys • 2 × NVIDIA GeForce RTX 3090)')
  })

  it('names a cluster that is no machine\'s by its name and its GPUs alone', () => {
    expect(targetLabel({ name: 'root', status: 'healthy' })).toBe('root')
    expect(targetLabel({ name: 'root', status: 'healthy', gpus: [RTX] })).toBe('root (2 × NVIDIA GeForce RTX 3090)')
  })

  it('takes a GPU from what the machine reports, before anything has readied it, and none when it reports none or has not said', () => {
    expect(reportsGpu({ gpus: [RTX] })).toBe(true)
    expect(reportsGpu({ gpus: [] })).toBe(false)
    expect(reportsGpu({})).toBe(false)
  })
})
