import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ListField } from './ListField'

function Listed({ start }: { start: readonly string[] }) {
  const [entries, setEntries] = useState(start)
  return (
    <>
      <ListField aria-label="Languages" value={entries} onChange={setEntries} />
      <output>{JSON.stringify(entries)}</output>
      <button type="button" onClick={() => setEntries(['go'])}>Put back</button>
    </>
  )
}

const field = () => screen.getByRole('textbox', { name: 'Languages' })
const kept = () => JSON.parse(screen.getByRole('status').textContent!) as string[]

describe('a list written in one line', () => {
  it('can be typed one letter at a time, commas and spaces included', async () => {
    render(<Listed start={[]} />)
    await userEvent.type(field(), 'node, python')
    expect(field()).toHaveValue('node, python')
    expect(kept()).toEqual(['node', 'python'])
  })

  it('takes an entry out as it is deleted, and holds nothing once it is empty', async () => {
    render(<Listed start={['node', 'python']} />)
    await userEvent.type(field(), '{Backspace>8/}')
    expect(field()).toHaveValue('node')
    expect(kept()).toEqual(['node'])
    await userEvent.clear(field())
    expect(kept()).toEqual([])
  })

  it('keeps an entry of two words whole, unless a space also parts them', async () => {
    const parted: string[][] = []
    const { rerender } = render(<ListField aria-label="Languages" value={[]} onChange={(entries) => parted.push(entries)} />)
    await userEvent.click(field())
    await userEvent.paste('visual basic, go')
    rerender(<ListField aria-label="Languages" spaced value={[]} onChange={(entries) => parted.push(entries)} />)
    await userEvent.paste('visual basic, go')
    expect(parted).toEqual([['visual basic', 'go'], ['visual', 'basic', 'go']])
  })

  it('gives only the entries it accepts, and shows just those once the person has moved on', async () => {
    const given: string[][] = []
    function Ports() {
      const [entries, setEntries] = useState<string[]>([])
      return <ListField aria-label="Languages" value={entries} accepts={(entry) => /^\d+$/.test(entry)} onChange={(next) => { given.push(next); setEntries(next) }} />
    }
    render(<Ports />)
    await userEvent.type(field(), '80, 443, web')
    expect(field()).toHaveValue('80, 443, web')
    expect(given.at(-1)).toEqual(['80', '443'])
    await userEvent.tab()
    expect(field()).toHaveValue('80, 443')
  })

  it('shows the list again when it is changed from outside', async () => {
    render(<Listed start={['node']} />)
    await userEvent.type(field(), ', python')
    await userEvent.click(screen.getByRole('button', { name: 'Put back' }))
    expect(field()).toHaveValue('go')
  })
})
