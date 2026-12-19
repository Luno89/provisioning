import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'delete'))
import { listStoredFiles, revokeFileShare, shareUrl, storedFileUrl } from './files'
import { api, API_BASE } from '../../../api/client'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const { get, delete: del } = answeringApi(api, [])

describe('stored files, asked about by an id whatever it carries', () => {
  it('lists the files of the project or conversation it names', async () => {
    await listStoredFiles({ kind: 'project', projectId: AWKWARD_ID }, '')
    await listStoredFiles({ kind: 'conversation', conversationId: AWKWARD_ID }, '')
    await listStoredFiles({ kind: 'mine' }, '')
    expect(get).toHaveBeenCalledWith(`/files/projects/${AWKWARD_SEGMENT}/list`, { params: { dir: '' } })
    expect(get).toHaveBeenCalledWith(`/files/conversations/${AWKWARD_SEGMENT}/list`, { params: { dir: '' } })
    expect(get).toHaveBeenCalledWith('/files/mine/list', { params: { dir: '' } })
  })

  it('links to the file it names, inline or as a download, with its path as one query value', () => {
    const scope = { kind: 'project', projectId: AWKWARD_ID } as const
    expect(storedFileUrl(scope, 'a b/c&d.txt')).toBe(`${API_BASE}/files/projects/${AWKWARD_SEGMENT}/content?path=a%20b%2Fc%26d.txt`)
    expect(storedFileUrl(scope, 'a b/c&d.txt', true)).toBe(`${API_BASE}/files/projects/${AWKWARD_SEGMENT}/content?path=a%20b%2Fc%26d.txt&inline=1`)
  })

  it('revokes and links to the share it names', async () => {
    await revokeFileShare(AWKWARD_ID)
    expect(del).toHaveBeenCalledWith(`/files/shares/${AWKWARD_SEGMENT}`)
    expect(shareUrl(AWKWARD_ID, 'https://koala.test')).toBe(new URL(`${API_BASE}/share/${AWKWARD_SEGMENT}`, 'https://koala.test').toString())
  })
})
