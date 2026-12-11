import { FOLLOWED, type ServerOrder } from '../api/server-orders'

type Progress = Pick<ServerOrder, 'state' | 'recoveryKit'> & { backups?: Pick<NonNullable<ServerOrder['backups']>, 'state'> }

export function stillWorking(order: Progress): boolean {
  if (order.state === 'waiting-key') return false
  if (FOLLOWED.includes(order.state)) return true
  if (order.state !== 'ready' || !order.backups) return false
  if (order.backups.state === 'making') return true
  return order.backups.state !== 'waiting' && order.recoveryKit === 'none'
}

export function saveTextFile(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  URL.revokeObjectURL(url)
}
