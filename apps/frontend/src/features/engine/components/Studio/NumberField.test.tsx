import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NumberSetting } from '@koala/agent-engine/procedure'
import { NumberField } from './NumberField'

const WHOLE: NumberSetting = { type: 'integer', minimum: 256, maximum: 1000 }
const SHARE: NumberSetting = { type: 'number', minimum: 0, maximum: 2 }
const ANY: NumberSetting = { type: 'number' }

function Held({ range, start, given }: { range: NumberSetting; start?: number; given: (number | undefined)[] }) {
  const [value, setValue] = useState<number | undefined>(start)
  return (
    <>
      <NumberField name="Amount" range={range} value={value} onChange={(next) => { given.push(next); setValue(next) }} />
      <button type="button" onClick={() => setValue(700)}>Put back</button>
    </>
  )
}

const held = (range: NumberSetting, start?: number) => {
  const given: (number | undefined)[] = []
  render(<Held range={range} given={given} {...(start === undefined ? {} : { start })} />)
  return given
}
const field = () => screen.getByRole('textbox', { name: 'Amount' })

describe('a field for a number', () => {
  it('takes no letters, says why, and keeps the number it held', async () => {
    const given = held(WHOLE, 900)
    await userEvent.type(field(), 'abc')
    expect(field()).toHaveValue('900')
    expect(given).toEqual([])
    expect(screen.getByRole('alert')).toHaveTextContent('"900c" was not taken: Amount has to be a whole number')
    expect(field()).toBeInvalid()
  })

  it('says a number out of its range is, until it is in it', async () => {
    const given = held(WHOLE)
    await userEvent.type(field(), '90')
    expect(screen.getByRole('alert')).toHaveTextContent('Amount has to be at least 256')
    await userEvent.type(field(), '0')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(field()).toBeValid()
    await userEvent.type(field(), '0')
    expect(screen.getByRole('alert')).toHaveTextContent('Amount can be at most 1000')
    expect(given).toEqual([9, 90, 900, 9000])
  })

  it('takes a fraction one key at a time where one is meant, and none where it is not', async () => {
    const given = held(SHARE)
    await userEvent.type(field(), '0.05')
    expect(field()).toHaveValue('0.05')
    expect(given.at(-1)).toBe(0.05)
    await userEvent.type(field(), '-')
    expect(screen.getByRole('alert')).toHaveTextContent('"0.05-" was not taken: Amount has to be a number')
    expect(field()).toHaveValue('0.05')
  })

  it('refuses a number too long to be one', async () => {
    const given = held(ANY, 5)
    await userEvent.clear(field())
    await userEvent.paste('9'.repeat(400))
    expect(given).toEqual([undefined])
    expect(screen.getByRole('alert')).toHaveTextContent('was not taken: Amount has to be a number')
  })

  it('takes a number below zero where nothing forbids it', async () => {
    const given = held(ANY)
    await userEvent.type(field(), '-4')
    expect(field()).toHaveValue('-4')
    expect(given).toEqual([-4])
  })

  it('holds nothing once emptied, and shows a number changed from outside', async () => {
    const given = held(WHOLE, 900)
    await userEvent.clear(field())
    expect(given).toEqual([undefined])
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Put back' }))
    expect(field()).toHaveValue('700')
  })
})
