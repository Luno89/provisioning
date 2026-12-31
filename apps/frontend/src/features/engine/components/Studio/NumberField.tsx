import { useState } from 'react'
import { settingsProblems, type NumberSetting } from '@koala/agent-engine/procedure'

const REFUSED = Symbol('refused')

function numberIn(text: string, range: NumberSetting): number | undefined | typeof REFUSED {
  const whole = range.type === 'integer'
  const signed = range.minimum === undefined || range.minimum < 0
  if (text === '' || (signed && text === '-')) return undefined
  if (!(whole ? /^-?\d+$/ : /^-?\d+(\.\d*)?$/).test(text) || (text.startsWith('-') && !signed)) return REFUSED
  const number = Number(text)
  return Number.isFinite(number) ? number : REFUSED
}

export interface NumberFieldProps {
  name: string
  range: NumberSetting
  value: number | undefined
  onChange: (value: number | undefined) => void
  className?: string
  placeholder?: string
  title?: string
  disabled?: boolean
}

export function NumberField({ name, range, value, onChange, ...input }: NumberFieldProps) {
  const [typed, setTyped] = useState('')
  const [refused, setRefused] = useState<string>()
  const called = range.title ?? name
  const problem = refused !== undefined
    ? `"${refused}" was not taken: ${called} has to be a ${range.type === 'integer' ? 'whole number' : 'number'}`
    : value === undefined ? undefined : settingsProblems(range, value, called)[0]

  const take = (text: string) => {
    const wanted = numberIn(text, range)
    if (wanted === REFUSED) return setRefused(text)
    setRefused(undefined)
    setTyped(text)
    if (wanted !== value) onChange(wanted)
  }

  return (
    <>
      <input
        {...input}
        aria-label={name}
        aria-invalid={problem !== undefined}
        inputMode={range.type === 'integer' ? 'numeric' : 'decimal'}
        value={numberIn(typed, range) === value ? typed : String(value ?? '')}
        onChange={(event) => take(event.target.value.trim())}
        onBlur={() => setTyped('')}
      />
      {problem && <span role="alert" className="block text-[11px] text-red-300">{problem}</span>}
    </>
  )
}
