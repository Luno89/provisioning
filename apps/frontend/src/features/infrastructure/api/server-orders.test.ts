import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../api/client', () => ({
  api: { post: vi.fn() },
  API_BASE: '/api',
}))

import { api } from '../../../api/client'
import { askBackupsAgain, downloadRecoveryKit } from './server-orders'

const mocked = vi.mocked(api)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('the recovery kit of a server Koala bought', () => {
  it('comes with the file name Koala gave it, after the person proves it is them', async () => {
    mocked.post.mockResolvedValue({ data: 'KOALA RECOVERY KIT', headers: { 'content-disposition': 'attachment; filename="koala-root.dev-recovery.txt"' } })
    await expect(downloadRecoveryKit('order/1', { password: 'the-password' })).resolves.toEqual({ fileName: 'koala-root.dev-recovery.txt', text: 'KOALA RECOVERY KIT' })
    expect(mocked.post).toHaveBeenCalledWith('/server-orders/order%2F1/recovery-kit', { password: 'the-password' }, expect.objectContaining({ responseType: 'text' }))
  })

  it('is refused, saying why, when Koala sent it without a file name to save it under', async () => {
    mocked.post.mockResolvedValue({ data: 'KOALA RECOVERY KIT', headers: {} })
    await expect(downloadRecoveryKit('o1', { password: 'the-password' })).rejects.toThrow('Koala sent the recovery kit without its file name')
  })
})

describe('asking for a server\'s backups again', () => {
  it('asks for that order\'s backups and answers with the order as Koala now has it', async () => {
    mocked.post.mockResolvedValue({ data: { id: 'o1', backups: { state: 'making' } } })
    await expect(askBackupsAgain('o1')).resolves.toEqual({ id: 'o1', backups: { state: 'making' } })
    expect(mocked.post).toHaveBeenCalledWith('/server-orders/o1/backups-again', {})
  })
})
