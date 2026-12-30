import { useState } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SettingsFields from './SettingsFields'
import { builtInCatalogue, type GroupSetting } from '@koala/agent-engine/procedure'

const show = (schema: Parameters<typeof SettingsFields>[0]['schema'], value: unknown = {}) => {
  const onChange = vi.fn()
  render(<SettingsFields schema={schema} value={value} disabled={false} onChange={onChange} />)
  return onChange
}

describe('the form a node settles its settings in', () => {
  it('offers a checkbox for a true or false setting, and reports it ticked', async () => {
    const onChange = show({
      type: 'object',
      properties: {
        shared: { type: 'boolean', title: 'The model may also choose this', describe: 'Tick to offer it to the model as well.' },
      },
    } as never)

    const box = screen.getByRole('checkbox', { name: 'The model may also choose this' })
    expect(box).not.toBeChecked()
    expect(screen.getByText('Tick to offer it to the model as well.')).toBeInTheDocument()

    await userEvent.click(box)

    expect(onChange).toHaveBeenCalledWith({ shared: true })
  })

  it('shows a setting that is already on as on', () => {
    show({ type: 'object', properties: { shared: { type: 'boolean', title: 'Shared' } } } as never, { shared: true })

    expect(screen.getByRole('checkbox', { name: 'Shared' })).toBeChecked()
  })

  it('says so plainly when a node has nothing to set', () => {
    show({ type: 'object', properties: {} } as never)

    expect(screen.getByText('This node has nothing to set.')).toBeInTheDocument()
  })
})

describe('what a Call Tool step actually offers in the inspector', () => {
  it('renders the real node’s settings, including whether the model may also choose it', () => {
    const definition = builtInCatalogue().get('call-tool')
    show(definition!.settings as never, { tool: 'mark_done' })

    expect(screen.getByRole('checkbox', { name: 'The model may also choose this' })).toBeInTheDocument()
    expect(screen.getByLabelText('Tool')).toHaveValue('mark_done')
  })
})

describe('a setting that is written or picked', () => {
  const schema: GroupSetting = {
    type: 'object',
    properties: {
      title: { type: 'string', title: 'Title' },
      prompt: { type: 'string', title: 'Prompt', multiline: true },
      tone: { type: 'string', title: 'Tone', enum: ['plain', 'warm'] },
    },
  }

  function Settled({ settled }: { settled: (value: Record<string, unknown>) => void }) {
    const [value, setValue] = useState<Record<string, unknown>>({ title: 'Draft', prompt: 'Be kind', tone: 'plain' })
    return <SettingsFields schema={schema} value={value} disabled={false} onChange={(next) => { setValue(next); settled(next) }} />
  }

  it('shows what the person wrote and picked, and settles it beside the settings left alone', async () => {
    const settled = vi.fn()
    render(<Settled settled={settled} />)

    await userEvent.type(screen.getByLabelText('Title'), ' two')
    expect(screen.getByLabelText('Title')).toHaveValue('Draft two')
    expect(settled).toHaveBeenLastCalledWith({ title: 'Draft two', prompt: 'Be kind', tone: 'plain' })

    await userEvent.type(screen.getByLabelText('Prompt'), '{Enter}and brief')
    expect(screen.getByLabelText('Prompt')).toHaveValue('Be kind\nand brief')
    expect(settled).toHaveBeenLastCalledWith({ title: 'Draft two', prompt: 'Be kind\nand brief', tone: 'plain' })

    await userEvent.selectOptions(screen.getByLabelText('Tone'), 'warm')
    expect(screen.getByLabelText('Tone')).toHaveValue('warm')
    expect(settled).toHaveBeenLastCalledWith({ title: 'Draft two', prompt: 'Be kind\nand brief', tone: 'warm' })
  })
})

describe('what a Choose Model step takes for its numbers', () => {
  it('keeps the numbers it held when letters are typed, and says why', async () => {
    const onChange = show(builtInCatalogue().get('choose-model')!.settings, { replyCeiling: 900, temperature: 1 })

    await userEvent.type(screen.getByLabelText('Reply ceiling'), 'e')
    await userEvent.type(screen.getByLabelText('Temperature'), 'x')

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getAllByRole('alert').map((said) => said.textContent)).toEqual([
      '"900e" was not taken: Reply ceiling has to be a whole number',
      '"1x" was not taken: Temperature has to be a number',
    ])

    await userEvent.type(screen.getByLabelText('Reply ceiling'), '0')
    expect(onChange).toHaveBeenLastCalledWith({ replyCeiling: 9000, temperature: 1 })
    await userEvent.clear(screen.getByLabelText('Temperature'))
    expect(onChange).toHaveBeenLastCalledWith({ replyCeiling: 900 })
  })
})
