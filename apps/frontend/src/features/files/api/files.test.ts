import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'delete'))
import { dropStoredFiles, fetchStoredPicture, listOwnGifs, listStoredFiles, ownGifUrl, postOwnGif, removeOwnGif, revokeFileShare, shareUrl, storedFileUrl } from './files'
import { api, API_BASE } from '../../../api/client'
import { DROP_TYPE } from '../../../shared/lib/drop-body'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const { get, post, delete: del } = answeringApi(api, [])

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

  it('keeps a picture from the web in the place it names, waiting as long as that takes', async () => {
    const kept = { id: 'f1', path: 'chat/cat.png', size: 3, type: 'image/png' }
    post.mockResolvedValue({ data: kept })
    await expect(fetchStoredPicture({ kind: 'conversation', conversationId: AWKWARD_ID }, 'chat/cat.png', 'https://cats.test/cat.png')).resolves.toEqual(kept)
    expect(post).toHaveBeenCalledWith(`/files/conversations/${AWKWARD_SEGMENT}/fetched`, { path: 'chat/cat.png', url: 'https://cats.test/cat.png' }, { timeout: 0 })
  })

  it('posts a gif the person keeps into the place it names, lists them, removes and links to one', async () => {
    const kept = { id: 'f2', path: 'chat/dance.gif', size: 3, type: 'image/gif' }
    post.mockResolvedValue({ data: kept })
    await expect(postOwnGif({ kind: 'project', projectId: AWKWARD_ID }, 'chat/dance.gif', 'g1')).resolves.toEqual(kept)
    expect(post).toHaveBeenCalledWith(`/files/projects/${AWKWARD_SEGMENT}/gif`, { path: 'chat/dance.gif', gif: 'g1' }, { timeout: 0 })
    get.mockResolvedValue({ data: [{ id: 'g1' }] })
    await expect(listOwnGifs()).resolves.toEqual([{ id: 'g1' }])
    expect(get).toHaveBeenLastCalledWith('/files/gifs')
    del.mockResolvedValue({ data: { id: 'g1' } })
    await expect(removeOwnGif(AWKWARD_ID)).resolves.toEqual({ id: 'g1' })
    expect(del).toHaveBeenLastCalledWith(`/files/gifs/${AWKWARD_SEGMENT}`)
    expect(ownGifUrl(AWKWARD_ID)).toBe(`${API_BASE}/files/stored/${AWKWARD_SEGMENT}?inline=1`)
  })

  it('sends a drop as one body naming each file before its bytes, and tells how much of it has gone', async () => {
    post.mockResolvedValue({ data: { files: [{ path: 'docs/a.txt', id: 'f1' }] } })
    const shares: number[] = []
    await expect(dropStoredFiles({ kind: 'mine' }, 'docs', [{ path: 'a.txt', file: new File(['hey'], 'a.txt') }], true, (share) => shares.push(share)))
      .resolves.toEqual({ files: [{ path: 'docs/a.txt', id: 'f1' }] })
    const [url, body, config] = post.mock.calls[0] as [string, Blob, { headers: Record<string, string>; timeout: number; onUploadProgress: (event: { loaded: number; total?: number }) => void }]
    expect(url).toBe('/files/mine/drop')
    const reader = new FileReader()
    const read = new Promise((resolve) => reader.addEventListener('load', () => resolve(reader.result)))
    reader.readAsText(body)
    await expect(read).resolves.toBe('{"dir":"docs","replace":true}\n{"path":"a.txt","size":3}\nhey')
    expect(config).toMatchObject({ headers: { 'Content-Type': DROP_TYPE }, timeout: 0, maxBodyLength: Infinity })
    config.onUploadProgress({ loaded: 1, total: 4 })
    config.onUploadProgress({ loaded: 1 })
    expect(shares).toEqual([0.25, 0])
  })

  it('revokes and links to the share it names', async () => {
    await revokeFileShare(AWKWARD_ID)
    expect(del).toHaveBeenCalledWith(`/files/shares/${AWKWARD_SEGMENT}`)
    expect(shareUrl(AWKWARD_ID, 'https://koala.test')).toBe(new URL(`${API_BASE}/share/${AWKWARD_SEGMENT}`, 'https://koala.test').toString())
  })
})
