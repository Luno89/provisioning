import { vi } from 'vitest'

export const seen: { props: Record<string, Record<string, unknown>> } = { props: {} }

export const went = vi.fn()

export const stub = (name: string) => ({
  default: (props: Record<string, unknown>) => {
    seen.props[name] = props
    return <div data-testid={name} />
  },
})
