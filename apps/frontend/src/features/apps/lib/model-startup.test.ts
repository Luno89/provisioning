import { describe, expect, it } from 'vitest'
import { downloadWords, loadWords, startupSteps } from './model-startup'

describe('a model server\'s start in words', () => {
  it('lists every phase, marking those passed, the one it is in and those to come', () => {
    expect(startupSteps('compiling')).toEqual([
      { phase: 'downloading', label: 'Downloading the model', state: 'done' },
      { phase: 'loading-weights', label: 'Loading weights', state: 'done' },
      { phase: 'compiling', label: 'Compiling', state: 'now' },
      { phase: 'warming-up', label: 'Warming up', state: 'later' },
      { phase: 'ready', label: 'Ready', state: 'later' },
    ])
  })

  it('says how much of the download has come, how fast and how long is left', () => {
    expect(downloadWords({ done: 8_100_000_000, total: 19_000_000_000, file: 'a', bytesPerSecond: 98_000_000, stalled: false })).toEqual({ amount: '8.1 GB of 19.0 GB', percent: 42, rate: '98 MB/s', left: 'about 2 min left' })
    expect(downloadWords({ done: 18_000_000_000, total: 19_000_000_000, file: 'a', bytesPerSecond: 100_000_000, stalled: false }).left).toBe('less than a minute left')
    expect(downloadWords({ done: 1_000, total: 2_000_000, file: 'a', bytesPerSecond: 500_000, stalled: false }).rate).toBe('500 KB/s')
  })

  it('guesses no time left while nothing comes or once it stalled', () => {
    expect(downloadWords({ done: 1, total: 10, file: 'a', bytesPerSecond: 0, stalled: false }).left).toBeUndefined()
    expect(downloadWords({ done: 1, total: 10, file: 'a', bytesPerSecond: 5, stalled: true }).left).toBeUndefined()
  })

  it('describes Radiance weight loading progress from preparing through reading bytes to starting', () => {
    expect(loadWords({ phase: 'preparing' })).toEqual({ note: 'Preparing weights to load…' })
    expect(loadWords({ phase: 'reading', readBytes: 8_000_000_000, totalBytes: 32_000_000_000 })).toEqual({ amount: '8.0 GB of 32.0 GB', percent: 25 })
    expect(loadWords({ phase: 'starting' })).toEqual({ note: 'Starting model engine…' })
  })
})
