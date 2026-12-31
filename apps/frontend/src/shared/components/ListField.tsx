import { useState, type InputHTMLAttributes } from 'react'

const same = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((entry, index) => entry === other[index])

export type ListFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'> & {
  value: readonly string[]
  onChange: (entries: string[]) => void
  accepts?: (entry: string) => boolean
  spaced?: boolean
}

export function ListField({ value, onChange, accepts = () => true, spaced = false, ...input }: ListFieldProps) {
  const [typed, setTyped] = useState('')
  const entriesIn = (text: string): string[] =>
    text.split(spaced ? /[\s,]+/ : ',').map((entry) => entry.trim()).filter((entry) => entry !== '' && accepts(entry))

  return (
    <input
      {...input}
      value={same(entriesIn(typed), value) ? typed : value.join(', ')}
      onChange={(event) => {
        setTyped(event.target.value)
        onChange(entriesIn(event.target.value))
      }}
      onBlur={() => setTyped('')}
    />
  )
}
