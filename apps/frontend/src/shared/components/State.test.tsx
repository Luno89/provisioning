import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { State } from './State'

describe('a state', () => {
  it('is a word beside a dot of its colour: green running, amber waiting, red not answering, grey off', () => {
    render(<><State tone="good">Running</State><State tone="warn">Deploying</State><State tone="bad">Not answering</State><State tone="off">Stopped</State></>)
    const dotOf = (word: string) => screen.getByText(word).querySelector('[aria-hidden="true"]')?.className ?? ''
    expect(dotOf('Running')).toContain('bg-emerald-400')
    expect(dotOf('Deploying')).toContain('bg-amber-400')
    expect(dotOf('Not answering')).toContain('bg-rose-500')
    expect(dotOf('Stopped')).toContain('bg-slate-500')
  })

  it('says its word to someone who cannot see the colour', () => {
    render(<State tone="bad">Failed</State>)
    expect(screen.getByText('Failed')).toHaveTextContent(/^Failed$/)
  })
})
