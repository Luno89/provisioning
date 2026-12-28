import type { TreeAsk, TreeRunStatus } from '../api/grove'

export const asksOf = (status: TreeRunStatus | undefined): readonly TreeAsk[] =>
  status?.state === 'running' ? status.asking ?? [] : []
