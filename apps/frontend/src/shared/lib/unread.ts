export interface Read {
  data: unknown
  isError: boolean
  error: unknown
  refetch: () => Promise<unknown>
}

export interface Unread {
  what: string
  error: unknown
  retry: () => void
}

const unreadAmong = (reads: readonly (readonly [string, Read])[]): Unread | undefined => {
  const failed = reads.filter(([, read]) => read.isError && read.data === undefined)
  const first = failed[0]
  if (!first) return undefined
  return {
    what: first[0],
    error: first[1].error,
    retry: () => { for (const [, read] of failed) void read.refetch() },
  }
}

export const unreadOf = (reads: Readonly<Record<string, Read>>): Unread | undefined => unreadAmong(Object.entries(reads))

export const unreadOfEach = (what: string, reads: readonly Read[]): Unread | undefined => unreadAmong(reads.map((read) => [what, read] as const))
