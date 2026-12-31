import { describe, expect, it } from 'vitest'
import { recognitionPicks, recognitionPlace, recognitionSaid } from './photo-recognition'

const nvidia = { vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true, resource: 'nvidia.com/gpu' }
const amd = { vendor: 'amd' as const, model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, count: 1, runtime: true, resource: 'amd.com/gpu-ai-pro-r9700' }
const desk = { name: 'desk', machineId: 'desk', gpus: [nvidia, amd] }

describe('where Immich\'s photo recognition can be put', () => {
  it('offers the CPU first, then one GPU of each vendor the machine can give', () => {
    expect(recognitionPicks(desk, 'none')).toEqual({ options: [{ value: 'none', label: 'CPU' }, { value: 'nvidia', label: 'One NVIDIA GPU' }, { value: 'amd', label: 'One AMD GPU' }] })
  })

  it('offers the CPU alone on a machine with no GPU to give, saying why', () => {
    expect(recognitionPicks({ ...desk, gpus: [] }, 'none')).toEqual({
      options: [{ value: 'none', label: 'CPU' }],
      problem: 'desk shows no GPU: no NVIDIA or AMD GPU answers there, so apps there cannot be given one. Photo recognition runs on the CPU there until then.',
    })
  })

  it('keeps a GPU picked before that the machine cannot give any more in the list, saying so, rather than showing the CPU', () => {
    expect(recognitionPicks({ ...desk, gpus: [nvidia] }, 'amd')).toEqual({
      options: [{ value: 'none', label: 'CPU' }, { value: 'nvidia', label: 'One NVIDIA GPU' }, { value: 'amd', label: 'One AMD GPU, which desk cannot give now' }],
      gone: true,
    })
  })
})

describe('where Immich\'s photo recognition runs, in words', () => {
  const app = { status: 'running' }

  it('says the CPU when no GPU was picked', () => {
    expect(recognitionSaid(app, desk)).toBe('Smart search and face recognition run on the CPU.')
    expect(recognitionSaid({ ...app, immichGpu: 'none' }, desk)).toBe('Smart search and face recognition run on the CPU.')
  })

  it('names the card the machine gives under the resource its deploy took', () => {
    expect(recognitionSaid({ ...app, immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' }, desk)).toBe('Smart search and face recognition run on one of desk\'s NVIDIA GeForce RTX 3090 GPUs.')
    expect(recognitionSaid({ ...app, immichGpu: 'amd', gpuResource: 'amd.com/gpu-ai-pro-r9700' }, desk)).toBe('Smart search and face recognition run on desk\'s AMD Radeon AI PRO R9700 GPU.')
  })

  it('names the vendor alone while the machine shows no such card, or before an app is deployed there', () => {
    expect(recognitionPlace({ immichGpu: 'amd', gpuResource: 'amd.com/gpu-other' }, desk)).toBe('one AMD GPU')
    expect(recognitionPlace({ immichGpu: 'nvidia' }, undefined)).toBe('one NVIDIA GPU')
  })

  it('never says it runs while it does not', () => {
    const picked = { immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' }
    const set = 'Smart search and face recognition are set to run on one of desk\'s NVIDIA GeForce RTX 3090 GPUs.'
    expect(recognitionSaid({ ...picked, status: 'running', healthReason: 'photo recognition is not running: x waits for room' }, desk)).toBe(set)
    expect(recognitionSaid({ ...picked, status: 'deploying' }, desk)).toBe(set)
  })
})
