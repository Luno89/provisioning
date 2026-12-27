export interface Read {
  data: unknown
  isError: boolean
  error: unknown
  dataUpdatedAt: number
  refetch: () => Promise<unknown>
}

export interface Unread {
  what: string
  error: unknown
  retry: () => void
  since?: Date | undefined
}

export const nothingRead = (unread: Unread | undefined): unread is Unread & { since?: undefined } => unread !== undefined && unread.since === undefined

export const firstUnread = (...unreads: readonly (Unread | undefined)[]): Unread | undefined => unreads.find(nothingRead) ?? unreads.find((unread) => unread !== undefined)

const unreadAmong = (reads: readonly (readonly [string, Read])[]): Unread | undefined => {
  const failed = reads.filter(([, read]) => read.isError)
  const first = failed.find(([, read]) => read.data === undefined) ?? failed[0]
  if (!first) return undefined
  const [what, read] = first
  return {
    what,
    error: read.error,
    retry: () => { for (const [, one] of failed) void one.refetch() },
    ...(read.data === undefined ? {} : { since: new Date(read.dataUpdatedAt) }),
  }
}

export const unreadOf = (reads: Readonly<Record<string, Read>>): Unread | undefined => unreadAmong(Object.entries(reads))

export const unreadOfEach = (what: string, reads: readonly Read[]): Unread | undefined => unreadAmong(reads.map((read) => [what, read] as const))
