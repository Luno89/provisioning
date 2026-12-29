export interface Counted {
  unread: number
  named: number
}

export const countedIn = (projects: readonly Counted[]): Counted =>
  projects.reduce((sum, one) => ({ unread: sum.unread + one.unread, named: sum.named + one.named }), { unread: 0, named: 0 })
