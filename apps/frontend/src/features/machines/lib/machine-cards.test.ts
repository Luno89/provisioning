import { describe, expect, it } from 'vitest'
import type { Cluster } from '../../infrastructure'
import type { ClusterRow } from '../../monitoring'
import type { LocalAgentDevice } from '../api'
import { gpusSaid, machineAt, machineCards, runningSaid } from './machine-cards'

const device = (id: string, name: string, more: Partial<LocalAgentDevice> = {}): LocalAgentDevice => ({
  id, name, rootDir: '/home/me/koala', createdAt: '2026-01-01T00:00:00Z', online: true, agents: [], manualAgents: [], agentSignIns: {}, hiddenFolders: [], ...more,
})

const cluster = (id: string, machineId: string | undefined, name = id): Cluster => ({ id, name, status: 'healthy', ...(machineId ? { machineId } : {}) })

const health = (id: string, own: boolean, apps = 0): ClusterRow => ({
  id, name: id, state: 'ok', reasons: [], numbers: { nodes: 1, cpuShare: 0.4 }, history: { days: 10, applied: true, can: [] }, apps, own,
})

describe('the machines shown as cards', () => {
  it('gives each machine its cluster and that cluster\'s measurements, the one Koala runs on first and the rest by name', () => {
    const cards = machineCards(
      [device('d-desk', 'desk'), device('d-attic', 'attic'), device('d-koala', 'study')],
      [cluster('c-koala', 'd-koala'), cluster('c-attic', 'd-attic')],
      [health('c-koala', true, 2), health('c-attic', false)],
    )
    expect(cards.map((card) => [card.id, card.name, card.cluster?.id, card.health?.id, card.own])).toEqual([
      ['d-koala', 'study', 'c-koala', 'c-koala', true],
      ['d-attic', 'attic', 'c-attic', 'c-attic', false],
      ['d-desk', 'desk', undefined, undefined, false],
    ])
  })

  it('still shows a cluster whose machine is not among the machines, under the cluster\'s own name and id, so nothing on it is lost', () => {
    const cards = machineCards([device('d-desk', 'desk')], [cluster('c-old', 'd-gone', 'old box'), cluster('c-bare', undefined, 'bare')], [])
    expect(cards.map((card) => [card.id, card.name, card.device?.id, card.cluster?.id])).toEqual([
      ['c-bare', 'bare', undefined, 'c-bare'],
      ['d-desk', 'desk', 'd-desk', undefined],
      ['c-old', 'old box', undefined, 'c-old'],
    ])
  })
})

describe('the machine at an address', () => {
  const cards = machineCards([device('d-desk', 'desk')], [cluster('c-desk', 'd-desk'), cluster('c-old', 'd-gone', 'old box')], [])

  it('is found by the machine\'s id, and by its cluster\'s id, which is what an alert\'s mail knows', () => {
    expect(machineAt(cards, 'd-desk')?.name).toBe('desk')
    expect(machineAt(cards, 'c-desk')?.name).toBe('desk')
    expect(machineAt(cards, 'c-old')?.name).toBe('old box')
  })

  it('is none at an address no machine or cluster has', () => {
    expect(machineAt(cards, 'nowhere')).toBeUndefined()
  })
})

describe('what a card says of a machine\'s GPUs', () => {
  const gpu = { vendor: 'amd' as const, model: 'Radeon R9700', memoryMiB: 32768, count: 2, runtime: true }

  it('says once what the machine reports and its cluster offers when they agree', () => {
    expect(gpusSaid({ id: 'd', name: 'desk', own: false, device: device('d', 'desk', { gpus: [gpu] }), cluster: { ...cluster('c', 'd'), gpus: [gpu] } })).toEqual(['GPUs: 2 × Radeon R9700, 32 GiB each'])
  })

  it('keeps what only the cluster says, such as a card it cannot use yet or a problem reading them', () => {
    expect(gpusSaid({ id: 'd', name: 'desk', own: false, device: device('d', 'desk', { gpus: [gpu] }), cluster: { ...cluster('c', 'd'), gpus: [{ ...gpu, runtime: false }], gpuProblems: ['nvidia-smi is missing'] } })).toEqual([
      'GPUs: 2 × Radeon R9700, 32 GiB each',
      'GPUs: 2 × Radeon R9700, 32 GiB each, not usable yet: NVIDIA\'s CDI support is not installed',
      'GPUs could not be read: nvidia-smi is missing',
    ])
  })

  it('says what a cluster without its machine offers, and nothing of a machine that reports none', () => {
    expect(gpusSaid({ id: 'c', name: 'old box', own: false, cluster: { ...cluster('c', undefined), gpus: [gpu] } })).toEqual(['GPUs: 2 × Radeon R9700, 32 GiB each'])
    expect(gpusSaid({ id: 'd', name: 'desk', own: false, device: device('d', 'desk') })).toEqual([])
  })
})

describe('what a card says runs on a machine', () => {
  it('counts its apps and its coding agents, each in the singular when there is one', () => {
    expect(runningSaid({ id: 'd', name: 'desk', own: false, device: device('d', 'desk', { agents: [{ id: 'codex', title: 'Codex', state: 'ready', source: 'found' }] }), health: health('c', false, 2) })).toBe('2 apps · 1 coding agent')
    expect(runningSaid({ id: 'd', name: 'desk', own: false, device: device('d', 'desk'), health: health('c', false, 1) })).toBe('1 app · 0 coding agents')
  })

  it('leaves out what was not read: apps without measurements, agents without the machine', () => {
    expect(runningSaid({ id: 'd', name: 'desk', own: false, device: device('d', 'desk') })).toBe('0 coding agents')
    expect(runningSaid({ id: 'c', name: 'old box', own: false, health: health('c', false, 3) })).toBe('3 apps')
    expect(runningSaid({ id: 'c', name: 'old box', own: false })).toBe('')
  })
})
