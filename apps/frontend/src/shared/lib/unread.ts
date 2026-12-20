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

export const unreadOf = (reads: Readonly<Record<string, Read>>): Unread | undefined => {
  const failed = Object.entries(reads).filter(([, read]) => read.isError && read.data === undefined)
  const first = failed[0]
  if (!first) return undefined
  return {
    what: first[0],
    error: first[1].error,
    retry: () => { for (const [, read] of failed) void read.refetch() },
  }
}
