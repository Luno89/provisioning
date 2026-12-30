import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as filesApi from '../../files/api/files'
import { useChatAttachments } from './useChatAttachments'
import type { ChatProject } from '../lib/chat-composer'

vi.mock('../../files/api/files', async (orig) => ({
  ...(await orig<typeof filesApi>()),
  uploadStoredFile: vi.fn(),
  fetchStoredPicture: vi.fn(),
  postOwnGif: vi.fn(),
}))

beforeEach(() => { vi.clearAllMocks() })

const inChat = (id: string) => vi.fn(async () => id)

describe('files attached in a chat', () => {
  it('go to the chat\'s folder in its project, and are ready with the stored file\'s id', async () => {
    vi.mocked(filesApi.uploadStoredFile).mockImplementation(async (_scope, path, _file, onProgress) => { onProgress?.(1); return { path, id: 'file-1' } })
    const conversation = inChat('c1')
    const { result } = renderHook(() => useChatAttachments({ id: 'p1', state: 'known', name: 'Shop' }, conversation))
    const pdf = new File(['%PDF'], 'a/brief.pdf', { type: 'application/pdf' })
    act(() => result.current.attach([{ path: 'brief.pdf', file: pdf }]))
    expect(result.current.uploading).toBe(true)
    await waitFor(() => expect(result.current.ready).toHaveLength(1))
    expect(vi.mocked(filesApi.uploadStoredFile).mock.calls[0]!.slice(0, 3)).toEqual([{ kind: 'project', projectId: 'p1' }, 'chats/c1/a_brief.pdf', pdf])
    expect(result.current.ready[0]).toEqual({ fileId: 'file-1', name: 'a_brief.pdf', size: 4, type: 'application/pdf', project: { id: 'p1', name: 'Shop' } })
    act(() => result.current.clear())
    expect(result.current.attached).toEqual([])
  })

  it('are held, saying so, while the project they are kept in loads, and named for it once it is known', async () => {
    vi.mocked(filesApi.uploadStoredFile).mockImplementation(async (_scope, path) => ({ path, id: 'file-4' }))
    const { result, rerender } = renderHook(({ project }: { project: ChatProject }) => useChatAttachments(project, inChat('c6')), { initialProps: { project: { id: 'p1', state: 'loading' } as ChatProject } })
    expect(result.current.held).toBeUndefined()
    act(() => result.current.attach([{ path: 'menu.txt', file: new File(['menu'], 'menu.txt') }]))
    await waitFor(() => expect(result.current.attached[0]?.state).toBe('ready'))
    expect(vi.mocked(filesApi.uploadStoredFile).mock.calls[0]!.slice(0, 2)).toEqual([{ kind: 'project', projectId: 'p1' }, 'chats/c6/menu.txt'])
    expect(result.current.ready).toEqual([])
    expect(result.current.held).toBe('Loading the project these files are kept in')

    rerender({ project: { id: 'p1', state: 'known', name: 'Shop' } })
    expect(result.current.held).toBeUndefined()
    expect(result.current.ready).toEqual([{ fileId: 'file-4', name: 'menu.txt', size: 4, project: { id: 'p1', name: 'Shop' } }])
  })

  it('are held with the reason when the project they are kept in cannot be read', async () => {
    vi.mocked(filesApi.uploadStoredFile).mockImplementation(async (_scope, path) => ({ path, id: 'file-5' }))
    const { result } = renderHook(() => useChatAttachments({ id: 'p1', state: 'unreadable', why: 'Mongo is down.' }, inChat('c7')))
    act(() => result.current.attach([{ path: 'menu.txt', file: new File(['menu'], 'menu.txt') }]))
    await waitFor(() => expect(result.current.attached[0]?.state).toBe('ready'))
    expect(result.current.ready).toEqual([])
    expect(result.current.held).toBe('The project these files are kept in could not be read: Mongo is down.')
  })

  it('go to the chat\'s own files when it has no project', async () => {
    vi.mocked(filesApi.uploadStoredFile).mockImplementation(async (_scope, path) => ({ path, id: 'file-2' }))
    const { result } = renderHook(() => useChatAttachments(undefined, inChat('c2')))
    act(() => result.current.attach([{ path: 'x.png', file: new File(['x'], 'x.png') }]))
    await waitFor(() => expect(result.current.ready).toEqual([{ fileId: 'file-2', name: 'x.png', size: 1 }]))
    expect(vi.mocked(filesApi.uploadStoredFile).mock.calls[0]!.slice(0, 2)).toEqual([{ kind: 'conversation', conversationId: 'c2' }, 'x.png'])
  })

  it('take the next free name when the chat already has a file by that name, and say the name it was kept under', async () => {
    const taken = Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { error: 'photo.png is already there', exists: true } } })
    vi.mocked(filesApi.uploadStoredFile).mockImplementation(async (_scope, path) => {
      if (path === 'photo.png' || path === 'photo (2).png') throw taken
      return { path, id: 'file-3' }
    })
    const { result } = renderHook(() => useChatAttachments(undefined, inChat('c4')))
    act(() => result.current.attach([{ path: 'photo.png', file: new File(['png'], 'photo.png') }]))
    await waitFor(() => expect(result.current.ready).toEqual([{ fileId: 'file-3', name: 'photo (3).png', size: 3 }]))
    expect(vi.mocked(filesApi.uploadStoredFile).mock.calls.map((call) => call[1])).toEqual(['photo.png', 'photo (2).png', 'photo (3).png'])
    expect(result.current.attached[0]?.name).toBe('photo (3).png')
  })

  it('try no other name when an upload fails for any other reason', async () => {
    vi.mocked(filesApi.uploadStoredFile).mockRejectedValue(Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { error: 'photo.png is a folder' } } }))
    const { result } = renderHook(() => useChatAttachments(undefined, inChat('c5')))
    act(() => result.current.attach([{ path: 'photo.png', file: new File(['png'], 'photo.png') }]))
    await waitFor(() => expect(result.current.attached[0]?.state).toBe('failed'))
    expect(vi.mocked(filesApi.uploadStoredFile)).toHaveBeenCalledTimes(1)
  })

  it('keep why one failed to upload', async () => {
    vi.mocked(filesApi.uploadStoredFile).mockRejectedValue(Object.assign(new Error('507'), { response: { data: { error: 'The instance\'s files are full.' } } }))
    const { result } = renderHook(() => useChatAttachments(undefined, inChat('c3')))
    act(() => result.current.attach([{ path: 'x.png', file: new File(['x'], 'x.png') }]))
    await waitFor(() => expect(result.current.attached[0]?.state).toBe('failed'))
    expect(result.current.attached[0]?.why).toBe('The instance\'s files are full.')
    expect(result.current.ready).toEqual([])
  })

  it('take a gif from its link, fetched by Koala into the chat\'s place and named as it was kept', async () => {
    vi.mocked(filesApi.fetchStoredPicture).mockResolvedValue({ id: 'file-9', path: 'chats/c8/party (2).gif', size: 12, type: 'image/gif' })
    const { result } = renderHook(() => useChatAttachments({ id: 'p1', state: 'known', name: 'Shop' }, inChat('c8')))
    const link = 'https://pictures.example.test/fun/party.gif?x=1'
    await act(async () => { expect(await result.current.attachLink(link)).toEqual({ kept: true }) })
    expect(filesApi.fetchStoredPicture).toHaveBeenCalledWith({ kind: 'project', projectId: 'p1' }, 'chats/c8/party.gif', link)
    expect(result.current.ready).toEqual([{ fileId: 'file-9', name: 'party (2).gif', size: 12, type: 'image/gif', project: { id: 'p1', name: 'Shop' } }])
  })

  it('say why a gif could not be taken from its link', async () => {
    vi.mocked(filesApi.fetchStoredPicture).mockRejectedValue(Object.assign(new Error('400'), { response: { data: { error: 'What is at that link is not a picture Koala can show.' } } }))
    const { result } = renderHook(() => useChatAttachments(undefined, inChat('c9')))
    await act(async () => { expect(await result.current.attachLink('https://pictures.example.test/party.gif')).toEqual({ kept: false, why: 'What is at that link is not a picture Koala can show.' }) })
    expect(result.current.attached[0]).toMatchObject({ name: 'party.gif', state: 'failed', why: 'What is at that link is not a picture Koala can show.' })
    expect(result.current.ready).toEqual([])
  })

  it('take one of the person\'s own gifs into the chat\'s place, named as it was kept, or say why not', async () => {
    const party = { id: 'g1', name: 'party.gif', size: 12, addedAt: '2026-12-29T10:00:00Z' }
    vi.mocked(filesApi.postOwnGif).mockResolvedValueOnce({ id: 'file-9', path: 'chats/c8/party (2).gif', size: 12, type: 'image/gif' })
    const { result } = renderHook(() => useChatAttachments({ id: 'p1', state: 'known', name: 'Shop' }, inChat('c8')))
    await act(async () => { await result.current.attachGif(party) })
    expect(filesApi.postOwnGif).toHaveBeenCalledWith({ kind: 'project', projectId: 'p1' }, 'chats/c8/party.gif', 'g1')
    const taken = { fileId: 'file-9', name: 'party (2).gif', size: 12, type: 'image/gif', project: { id: 'p1', name: 'Shop' } }
    expect(result.current.ready).toEqual([taken])
    vi.mocked(filesApi.postOwnGif).mockRejectedValueOnce(Object.assign(new Error('404'), { response: { data: { error: 'That gif is not among yours.' } } }))
    await act(async () => { await result.current.attachGif(party) })
    expect(result.current.attached[1]).toMatchObject({ name: 'party.gif', state: 'failed', why: 'That gif is not among yours.' })
    expect(result.current.ready).toEqual([taken])
  })

  it('send no gif that is too big, and say so at once', () => {
    const big = new File(['GIF89a'], 'big.gif', { type: 'image/gif' })
    Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 + 1 })
    const conversation = inChat('c9')
    const { result } = renderHook(() => useChatAttachments(undefined, conversation))
    act(() => result.current.attach([{ path: 'big.gif', file: big }]))
    expect(result.current.attached[0]).toMatchObject({ name: 'big.gif', state: 'failed', why: 'A gif may be 25.0 MB at most, and this one is larger' })
    expect(conversation).not.toHaveBeenCalled()
    expect(filesApi.uploadStoredFile).not.toHaveBeenCalled()
  })

  it('upload nothing and say why when the chat could not be made', async () => {
    const { result } = renderHook(() => useChatAttachments(undefined, vi.fn(async () => { throw Object.assign(new Error('500'), { response: { data: { error: 'Mongo is down.' } } }) })))
    act(() => result.current.attach([{ path: 'x.png', file: new File(['x'], 'x.png') }]))
    await waitFor(() => expect(result.current.attached[0]?.why).toBe('Mongo is down.'))
    expect(filesApi.uploadStoredFile).not.toHaveBeenCalled()
  })
})
