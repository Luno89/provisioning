import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../api/client', () => ({
  api: { post: vi.fn() },
  API_BASE: '/api',
}))

import { api } from '../../../api/client'
import { askBackupsAgain, downloadRecoveryKit, sayKeyInstalled, takeOverServer } from './server-orders'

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

describe('taking over a server the person already has', () => {
  it('asks Koala to take over the server at the address typed, with its domains and where its sign-ins and DNS come from, and answers with the order Koala made', async () => {
    const ask = { address: '51.68.10.20', domain: 'koala-root.dev', ingressDomain: 'koala-people.app', acmeEmail: 'ops@koala-root.dev', domainDns: 'cloudflare', ingressDns: 'porkbun' }
    mocked.post.mockResolvedValue({ data: { id: 'o1', state: 'installing-key', takeOver: { address: '51.68.10.20' } } })
    await expect(takeOverServer(ask)).resolves.toEqual({ id: 'o1', state: 'installing-key', takeOver: { address: '51.68.10.20' } })
    expect(mocked.post).toHaveBeenCalledWith('/server-orders/take-over', ask)
  })

  it('tells Koala the person ran the command on the server, for that order alone, and answers with the order as Koala now has it', async () => {
    mocked.post.mockResolvedValue({ data: { id: 'order/1', state: 'checking-server' } })
    await expect(sayKeyInstalled('order/1')).resolves.toEqual({ id: 'order/1', state: 'checking-server' })
    expect(mocked.post).toHaveBeenCalledWith('/server-orders/order%2F1/key-installed', {})
  })
})

describe('asking for a server\'s backups again', () => {
  it('asks for that order\'s backups and answers with the order as Koala now has it', async () => {
    mocked.post.mockResolvedValue({ data: { id: 'o1', backups: { state: 'making' } } })
    await expect(askBackupsAgain('o1')).resolves.toEqual({ id: 'o1', backups: { state: 'making' } })
    expect(mocked.post).toHaveBeenCalledWith('/server-orders/o1/backups-again', {})
  })
})
