import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import * as filesApi from '../api/files'
import * as projectFilesApi from '../../projects/api/project-files'
import StoredFiles from './StoredFiles'
import ProjectStoredFiles from './ProjectStoredFiles'
import RepositoryFiles from './RepositoryFiles'
import OwnFiles from './OwnFiles'
import ChatFiles from './ChatFiles'
import FileShares from './FileShares'
import { refused } from '../../../test/refused'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api/files', async (orig) => ({
  ...(await orig<typeof filesApi>()),
  listStoredFiles: vi.fn(),
  uploadStoredFile: vi.fn(async (_scope: unknown, path: string) => ({ path, id: `id-${path}` })),
  dropStoredFiles: vi.fn(async (_scope: unknown, dir: string, picked: readonly { path: string }[]) => ({ files: picked.map((one) => ({ path: dir ? `${dir}/${one.path}` : one.path, id: `id-${one.path}` })) })),
  storedRoom: vi.fn(async () => ({ free: 1024 ** 3 })),
  removeStoredFile: vi.fn(async (_scope: unknown, path: string) => ({ path })),
  moveStoredFile: vi.fn(async (_scope: unknown, _from: string, to: string) => ({ path: to })),
  makeStoredFolder: vi.fn(async (_scope: unknown, path: string) => ({ path })),
  searchStoredFiles: vi.fn(),
  shareStoredFile: vi.fn(),
  listFileShares: vi.fn(async () => []),
  revokeFileShare: vi.fn(async (id: string) => ({ id })),
  readStoredText: vi.fn(async () => 'the brief, in words'),
}))

vi.mock('../../projects/api/project-files', async (orig) => ({
  ...(await orig<typeof projectFilesApi>()),
  dropIntoRepository: vi.fn(async (_id: string, _settings: unknown, files: readonly { path: string }[]) => ({ ok: true, paths: files.map((file) => file.path), commit: 'c1' })),
}))

const show = (node: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>,
)

const dropOn = (target: HTMLElement, files: File[]) => {
  const dataTransfer = { types: ['Files'], items: [], files, dropEffect: 'none' }
  fireEvent.dragEnter(target, { dataTransfer })
  fireEvent.drop(target, { dataTransfer })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(filesApi.listStoredFiles).mockResolvedValue([])
  vi.mocked(filesApi.listFileShares).mockResolvedValue([])
  vi.mocked(filesApi.storedRoom).mockResolvedValue({ free: 1024 ** 3 })
})

describe('a project\'s stored files', () => {
  it('lists them with their sizes and download links, uploads what is dropped into the folder it is dropped on', async () => {
    vi.mocked(filesApi.listStoredFiles).mockImplementation(async (_scope, dir) => (dir === '' ? [{ name: 'docs', path: 'docs', type: 'dir' }, { name: 'brief.pdf', path: 'brief.pdf', type: 'file', size: 2048 }] : []))
    show(<StoredFiles scope={{ kind: 'project', projectId: 'p1' }} />)
    expect(await screen.findByText('brief.pdf')).toBeInTheDocument()
    expect(screen.getByText('2.0 KB')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Download brief.pdf' })).toHaveAttribute('href', expect.stringContaining('/files/projects/p1/content?path=brief.pdf'))
    const pdf = new File(['%PDF'], 'spec.pdf', { type: 'application/pdf' })
    const docsTarget = screen.getAllByTestId('drop-target').find((element) => element.getAttribute('aria-label') === 'Drop to add to docs')!
    await act(async () => { dropOn(docsTarget, [pdf]) })
    await waitFor(() => expect(filesApi.uploadStoredFile).toHaveBeenCalledWith({ kind: 'project', projectId: 'p1' }, 'docs/spec.pdf', pdf, expect.any(Function), false))
  })

  it('shows and adds for someone who may not move or remove, offering no rename, remove or selection', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'a.txt', path: 'a.txt', type: 'file', size: 1 }])
    show(<StoredFiles scope={{ kind: 'project', projectId: 'p1' }} rearranges={false} />)
    expect(await screen.findByRole('button', { name: 'Open a.txt' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Download a.txt' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Upload' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Remove a.txt' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Rename a.txt' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Select a.txt' })).toBeNull()
  })

  it('removes only on a second click, and renames in place', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'a.txt', path: 'a.txt', type: 'file', size: 1 }])
    show(<StoredFiles scope={{ kind: 'mine' }} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove a.txt' }))
    expect(filesApi.removeStoredFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.txt for good' }))
    await waitFor(() => expect(filesApi.removeStoredFile).toHaveBeenCalledWith({ kind: 'mine' }, 'a.txt'))
    fireEvent.click(screen.getByRole('button', { name: 'Rename a.txt' }))
    const name = screen.getByRole('textbox', { name: 'New name for a.txt' })
    fireEvent.change(name, { target: { value: 'b.txt' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(filesApi.moveStoredFile).toHaveBeenCalledWith({ kind: 'mine' }, 'a.txt', 'b.txt'))
  })

  it('says why a file could not be removed, and keeps it listed', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'a.txt', path: 'a.txt', type: 'file', size: 1 }])
    vi.mocked(filesApi.removeStoredFile).mockRejectedValueOnce(refused(404, { error: 'There is no file a.txt.' }))
    show(<StoredFiles scope={{ kind: 'mine' }} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove a.txt' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.txt for good' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no file a.txt.')
    expect(screen.getByRole('button', { name: 'Open a.txt' })).toBeInTheDocument()
  })

  it('says why a folder could not be made', async () => {
    vi.mocked(filesApi.makeStoredFolder).mockRejectedValueOnce(refused(409, { error: 'docs is not a folder here' }))
    show(<StoredFiles scope={{ kind: 'mine' }} />)
    await screen.findByText(/Nothing here yet/)
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    const name = screen.getByRole('textbox', { name: 'Name of the new folder' })
    fireEvent.change(name, { target: { value: 'docs/invoices' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('docs is not a folder here')
  })

  it('shows a project\'s files at once, with nothing to choose first', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'photo.jpg', path: 'photo.jpg', type: 'file', size: 1 }])
    show(<ProjectStoredFiles projectId="p1" />)
    expect(await screen.findByText('photo.jpg')).toBeInTheDocument()
    expect(filesApi.listStoredFiles).toHaveBeenCalledWith({ kind: 'project', projectId: 'p1' }, '')
    const photo = new File(['x'], 'other.jpg', { type: 'image/jpeg' })
    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, [photo]) })
    await waitFor(() => expect(filesApi.uploadStoredFile).toHaveBeenCalledWith({ kind: 'project', projectId: 'p1' }, 'other.jpg', photo, expect.any(Function), false))
  })

  it('reaches a chat\'s own files under the chat', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'notes.txt', path: 'notes.txt', type: 'file', size: 4 }])
    show(<StoredFiles scope={{ kind: 'conversation', conversationId: 'c 1' }} />)
    expect(await screen.findByRole('link', { name: 'Download notes.txt' })).toHaveAttribute('href', expect.stringContaining('/files/conversations/c%201/content?path=notes.txt'))
  })
})

describe('browsing a project\'s files', () => {
  const scope = { kind: 'project' as const, projectId: 'p1' }
  const listing = [
    { name: 'docs', path: 'docs', type: 'dir' as const },
    { name: 'b.pdf', path: 'b.pdf', type: 'file' as const, size: 10, modified: '2026-10-02T00:00:00Z' },
    { name: 'a.png', path: 'a.png', type: 'file' as const, size: 999, modified: '2026-10-01T00:00:00Z' },
  ]

  it('makes a folder, finds files by name, and sorts by size', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue(listing)
    vi.mocked(filesApi.searchStoredFiles).mockResolvedValue([{ name: 'brief.pdf', path: 'docs/old/brief.pdf', type: 'file' }])
    show(<StoredFiles scope={scope} />)
    await screen.findByText('b.pdf')
    expect(screen.getAllByRole('button', { name: /^Open [ab]\./ }).map((button) => button.textContent)).toEqual(['a.png', 'b.pdf'])
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'size' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sort descending' }))
    expect(screen.getAllByRole('button', { name: /^Open [ab]\./ }).map((button) => button.textContent)).toEqual(['a.png', 'b.pdf'])

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    const name = screen.getByRole('textbox', { name: 'Name of the new folder' })
    fireEvent.change(name, { target: { value: 'invoices' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(filesApi.makeStoredFolder).toHaveBeenCalledWith(scope, 'invoices'))

    fireEvent.change(screen.getByRole('textbox', { name: 'Find in Files' }), { target: { value: 'brief' } })
    expect(await screen.findByText('docs/old/brief.pdf')).toBeInTheDocument()
    await waitFor(() => expect(filesApi.searchStoredFiles).toHaveBeenCalledWith(scope, 'brief'))
  })

  it('moves and removes several at once, and moves one by dragging it onto a folder', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue(listing)
    show(<StoredFiles scope={scope} />)
    await screen.findByText('b.pdf')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select a.png' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select b.pdf' }))
    expect(screen.getByTestId('selection')).toHaveTextContent('2 selected')
    fireEvent.click(screen.getByRole('button', { name: 'Move to…' }))
    const where = screen.getByRole('textbox', { name: 'Folder to move them to' })
    fireEvent.change(where, { target: { value: 'docs' } })
    fireEvent.keyDown(where, { key: 'Enter' })
    await waitFor(() => expect(filesApi.moveStoredFile).toHaveBeenCalledTimes(2))
    expect(vi.mocked(filesApi.moveStoredFile).mock.calls.map((call) => [call[1], call[2]])).toEqual([['a.png', 'docs/a.png'], ['b.pdf', 'docs/b.pdf']])

    vi.mocked(filesApi.moveStoredFile).mockClear()
    const data = new Map<string, string>()
    const dataTransfer = { types: [] as string[], setData: (type: string, value: string) => { data.set(type, value); dataTransfer.types = [...data.keys()] }, getData: (type: string) => data.get(type) ?? '', effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(screen.getByRole('button', { name: 'Open a.png' }).parentElement!, { dataTransfer })
    const folder = screen.getByText('docs').parentElement!
    fireEvent.dragOver(folder, { dataTransfer })
    fireEvent.drop(folder, { dataTransfer })
    await waitFor(() => expect(filesApi.moveStoredFile).toHaveBeenCalledWith(scope, 'a.png', 'docs/a.png'))

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select b.pdf' }))
    fireEvent.click(within(screen.getByTestId('selection')).getByRole('button', { name: /Remove/ }))
    fireEvent.click(within(screen.getByTestId('selection')).getByRole('button', { name: /Remove them for good/ }))
    await waitFor(() => expect(filesApi.removeStoredFile).toHaveBeenCalledWith(scope, 'b.pdf'))
  })

  it('says it could not read the files, with Try again, and lists them once Koala answers', async () => {
    vi.mocked(filesApi.listStoredFiles).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue(listing)
    show(<StoredFiles scope={scope} />)
    await saysItCouldNotRead('files', 'Request failed with status code 502', () => screen.findByText('b.pdf'))
  })

  it('says it could not search the files, with Try again, and shows what it finds once Koala answers', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue(listing)
    vi.mocked(filesApi.searchStoredFiles).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([{ name: 'brief.pdf', path: 'docs/old/brief.pdf', type: 'file' }])
    show(<StoredFiles scope={scope} />)
    await screen.findByText('b.pdf')
    fireEvent.change(screen.getByRole('textbox', { name: 'Find in Files' }), { target: { value: 'brief' } })
    await saysItCouldNotRead('files called anything like “brief”', 'Request failed with status code 502', () => screen.findByText('docs/old/brief.pdf'))
  })

  it('says it could not read a file it previews, with Try again, and shows it once Koala answers', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'brief.md', path: 'brief.md', type: 'file', size: 20 }])
    vi.mocked(filesApi.readStoredText).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show(<StoredFiles scope={scope} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open brief.md' }))
    expect(screen.queryByText('It could not be read.')).toBeNull()
    await saysItCouldNotRead('file brief.md', 'Request failed with status code 502', () => screen.findByText('the brief, in words'))
  })

  it('opens a file in a preview it can be shared from', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'brief.md', path: 'brief.md', type: 'file', size: 20 }, { name: 'logo.png', path: 'logo.png', type: 'file', size: 9 }])
    vi.mocked(filesApi.shareStoredFile).mockResolvedValue({ id: 'share-2', token: 'a'.repeat(32), ownerId: 'u1', path: 'brief.md', name: 'brief.md', createdAt: 't', expiresAt: 't' })
    show(<StoredFiles scope={scope} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open brief.md' }))
    expect(await screen.findByText('the brief, in words')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'How long the link lasts' }), { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make the link' }))
    await waitFor(() => expect(filesApi.shareStoredFile).toHaveBeenCalledWith(scope, 'brief.md', 30))
    expect((await screen.findByRole('textbox', { name: 'The link' }) as HTMLInputElement).value).toMatch(/\/share\/a{32}$/)
    fireEvent.click(screen.getByRole('button', { name: 'Close the preview' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open logo.png' }))
    expect(screen.getByRole('img', { name: 'logo.png' })).toHaveAttribute('src', expect.stringContaining('path=logo.png&inline=1'))
  })
})

describe('adding files', () => {
  const scope = { kind: 'project' as const, projectId: 'p1' }

  it('asks before replacing a file of the same name, sends nothing on Cancel, and replaces only once told to', async () => {
    vi.mocked(filesApi.listStoredFiles).mockImplementation(async (_scope, dir) => (dir === '' ? [{ name: 'report.pdf', path: 'report.pdf', type: 'file', size: 3, id: 'R' }] : []))
    show(<StoredFiles scope={scope} />)
    await screen.findByText('report.pdf')
    const report = new File(['new'], 'report.pdf')
    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, [report]) })
    const ask = await screen.findByRole('alertdialog')
    expect(ask).toHaveTextContent('Replace report.pdf? The file there now is replaced and can\'t be brought back.')
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(filesApi.uploadStoredFile).not.toHaveBeenCalled()

    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, [report]) })
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Replace' }))
    await waitFor(() => expect(filesApi.uploadStoredFile).toHaveBeenCalledWith(scope, 'report.pdf', report, expect.any(Function), true))
    expect(filesApi.uploadStoredFile).toHaveBeenCalledTimes(1)
  })

  it('names every file a batch would replace in one question, then sends the batch replacing', async () => {
    vi.mocked(filesApi.listStoredFiles).mockImplementation(async (_scope, dir) => (dir === '' ? [{ name: 'a.txt', path: 'a.txt', type: 'file', size: 1 }, { name: 'b.txt', path: 'b.txt', type: 'file', size: 1 }] : []))
    show(<StoredFiles scope={scope} />)
    await screen.findByText('a.txt')
    const files = [new File(['1'], 'a.txt'), new File(['2'], 'b.txt'), new File(['3'], 'c.txt')]
    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, files) })
    const ask = await screen.findByRole('alertdialog')
    expect(ask).toHaveTextContent('Replace a.txt and b.txt? The files there now are replaced and can\'t be brought back.')
    fireEvent.click(within(ask).getByRole('button', { name: 'Replace' }))
    await waitFor(() => expect(filesApi.dropStoredFiles).toHaveBeenCalledWith(scope, '', files.map((file) => ({ path: file.name, file })), true, expect.any(Function)))
    expect(filesApi.uploadStoredFile).not.toHaveBeenCalled()
  })

  it('sends several files as one batch, asking nothing when no name is taken', async () => {
    show(<StoredFiles scope={scope} />)
    await screen.findByText(/Nothing here yet/)
    const files = [new File(['1'], 'x.txt'), new File(['2'], 'y.txt')]
    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, files) })
    await waitFor(() => expect(filesApi.dropStoredFiles).toHaveBeenCalledWith(scope, '', files.map((file) => ({ path: file.name, file })), false, expect.any(Function)))
    expect(filesApi.dropStoredFiles).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks the same when the server finds the name taken first', async () => {
    vi.mocked(filesApi.uploadStoredFile).mockRejectedValueOnce(refused(409, { error: 'taken', exists: true }))
    show(<StoredFiles scope={scope} />)
    await screen.findByText(/Nothing here yet/)
    const late = new File(['x'], 'late.txt')
    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, [late]) })
    const ask = await screen.findByRole('alertdialog')
    expect(ask).toHaveTextContent('Replace late.txt?')
    fireEvent.click(within(ask).getByRole('button', { name: 'Replace' }))
    await waitFor(() => expect(filesApi.uploadStoredFile).toHaveBeenLastCalledWith(scope, 'late.txt', late, expect.any(Function), true))
  })

  it('says how much is needed and free, sending nothing, when it would not fit, and the same when the server says so', async () => {
    vi.mocked(filesApi.storedRoom).mockResolvedValueOnce({ free: 2048 })
    show(<StoredFiles scope={scope} />)
    await screen.findByText(/Nothing here yet/)
    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, [new File([new Uint8Array(3 * 1024)], 'big.bin')]) })
    expect(await screen.findByRole('alert')).toHaveTextContent('This needs 3.0 KB and only 2.0 KB is free, so nothing was uploaded.')
    expect(filesApi.uploadStoredFile).not.toHaveBeenCalled()

    vi.mocked(filesApi.dropStoredFiles).mockRejectedValueOnce(refused(507, { error: 'full', needed: 5 * 1024 ** 2, free: 1024 ** 2 }))
    await act(async () => { dropOn(screen.getAllByTestId('drop-target')[0]!, [new File(['1'], 'p.txt'), new File(['2'], 'q.txt')]) })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This needs 5.0 MB and only 1.0 MB is free, so nothing was uploaded.'))
  })
})

describe('moving files that are shared', () => {
  const scope = { kind: 'project' as const, projectId: 'p1' }
  const share = (id: string, fileId: string) => ({ id, token: 't'.repeat(32), ownerId: 'u1', fileId, path: 'x', name: 'x', createdAt: 't', expiresAt: 't' })

  it('says how many links a rename stops and moves only once told to', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'a.txt', path: 'a.txt', type: 'file', size: 1, id: 'A' }])
    vi.mocked(filesApi.listFileShares).mockResolvedValue([share('s1', 'A'), share('s2', 'A'), share('s3', 'Z')])
    show(<StoredFiles scope={scope} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Rename a.txt' }))
    const name = screen.getByRole('textbox', { name: 'New name for a.txt' })
    fireEvent.change(name, { target: { value: 'b.txt' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    const ask = await screen.findByRole('alertdialog')
    expect(ask).toHaveTextContent('Moving this stops 2 share links; whoever has them can no longer open the file.')
    expect(filesApi.moveStoredFile).not.toHaveBeenCalled()
    fireEvent.click(within(ask).getByRole('button', { name: 'Move anyway' }))
    await waitFor(() => expect(filesApi.moveStoredFile).toHaveBeenCalledWith(scope, 'a.txt', 'b.txt'))
  })

  it('counts the links on every file inside a folder that moves, and Cancel moves nothing', async () => {
    vi.mocked(filesApi.listStoredFiles).mockImplementation(async (_scope, dir) => (
      dir === '' ? [{ name: 'docs', path: 'docs', type: 'dir' }, { name: 'archive', path: 'archive', type: 'dir' }]
        : dir === 'docs' ? [{ name: 'c.txt', path: 'docs/c.txt', type: 'file', size: 1, id: 'C' }]
          : []))
    vi.mocked(filesApi.listFileShares).mockResolvedValue([share('s1', 'C')])
    show(<StoredFiles scope={scope} />)
    await screen.findByText('docs')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select docs' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move to…' }))
    const where = screen.getByRole('textbox', { name: 'Folder to move them to' })
    fireEvent.change(where, { target: { value: 'archive' } })
    fireEvent.keyDown(where, { key: 'Enter' })
    const ask = await screen.findByRole('alertdialog')
    expect(ask).toHaveTextContent('Moving this stops 1 share link; whoever has it can no longer open the file.')
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(filesApi.moveStoredFile).not.toHaveBeenCalled()
  })
})

describe('a chat\'s files', () => {
  it('are the chat\'s own folder, under its own title', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'notes.txt', path: 'notes.txt', type: 'file', size: 4 }])
    show(<ChatFiles conversationId="c1" />)
    expect(await screen.findByText('notes.txt')).toBeInTheDocument()
    expect(filesApi.listStoredFiles).toHaveBeenCalledWith({ kind: 'conversation', conversationId: 'c1' }, '')
    expect(screen.getByText('Files in this chat')).toBeInTheDocument()
  })
})

describe('the person\'s shared links', () => {
  it('lists each with how long it has left, opening by its token, and revokes one by its id', async () => {
    vi.mocked(filesApi.listFileShares).mockResolvedValue([{ id: 'share-1', token: 'b'.repeat(32), ownerId: 'u1', path: 'docs/a.pdf', name: 'a.pdf', createdAt: 't', expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }])
    show(<FileShares />)
    expect(await screen.findByText('3 days left')).toBeInTheDocument()
    expect(screen.getByTitle('docs/a.pdf').getAttribute('href')).toContain(`/share/${'b'.repeat(32)}`)
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing a.pdf' }))
    await waitFor(() => expect(filesApi.revokeFileShare).toHaveBeenCalledWith('share-1'))
  })

  it('says it could not read the shared links rather than that no file is shared, and lists them once Koala answers', async () => {
    vi.mocked(filesApi.listFileShares).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([{ id: 'share-1', token: 'b'.repeat(32), ownerId: 'u1', path: 'docs/a.pdf', name: 'a.pdf', createdAt: 't', expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }])
    show(<FileShares />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('No file is shared by a link.')).toBeNull()
    await saysItCouldNotRead('shared links', 'Request failed with status code 502', () => screen.findByText('3 days left'))
  })

  it('keeps the links it last read when they could not be refreshed, and says since when', async () => {
    vi.mocked(filesApi.listFileShares).mockResolvedValueOnce([{ id: 'share-1', token: 'b'.repeat(32), ownerId: 'u1', path: 'docs/a.pdf', name: 'a.pdf', createdAt: 't', expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }]).mockRejectedValue(new Error('Request failed with status code 502'))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><FileShares /></QueryClientProvider>)
    await screen.findByText('3 days left')
    await act(() => client.refetchQueries({ queryKey: filesApi.fileKeys.shares }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Koala has not been able to refresh its shared links since .+, so what is shown may be out of date: Request failed with status code 502/)
    expect(screen.getByText('3 days left')).toBeInTheDocument()
  })

  it('says why a link could not be stopped, and keeps it listed', async () => {
    vi.mocked(filesApi.listFileShares).mockResolvedValue([{ id: 'share-1', token: 'b'.repeat(32), ownerId: 'u1', path: 'docs/a.pdf', name: 'a.pdf', createdAt: 't', expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }])
    vi.mocked(filesApi.revokeFileShare).mockRejectedValueOnce(refused(404, { error: 'Not found' }))
    show(<FileShares />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop sharing a.pdf' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not found')
    expect(screen.getByTitle('docs/a.pdf')).toBeInTheDocument()
  })
})

describe('code dropped on the repository', () => {
  it('is committed in one drop, its bytes sent whole, onto the branch it was dropped on', async () => {
    show(<RepositoryFiles projectId="p1" branch="leaf/l1">{() => <span>tree</span>}</RepositoryFiles>)
    const code = new File([new Uint8Array([0, 255])], 'logo.png')
    await act(async () => { dropOn(screen.getByTestId('drop-target'), [code]) })
    await waitFor(() => expect(projectFilesApi.dropIntoRepository).toHaveBeenCalledWith('p1', { dir: '', ref: 'leaf/l1' }, [{ path: 'logo.png', file: code }], expect.any(Function)))
    expect(await screen.findByText('Committed logo.png to the branch leaf/l1.')).toBeInTheDocument()
  })

  it('says why the code was not committed', async () => {
    vi.mocked(projectFilesApi.dropIntoRepository).mockRejectedValueOnce(refused(409, { error: 'this project has no repository' }))
    show(<RepositoryFiles projectId="p1">{() => <span>tree</span>}</RepositoryFiles>)
    await act(async () => { dropOn(screen.getByTestId('drop-target'), [new File(['x'], 'a.ts')]) })
    expect(await screen.findByRole('alert')).toHaveTextContent('this project has no repository')
    expect(screen.queryByTestId('drop-outcome')).toBeNull()
  })
})

describe('code dropped on a story', () => {
  it('goes to the story and says what became of it', async () => {
    vi.mocked(projectFilesApi.dropIntoRepository).mockResolvedValueOnce({ ok: true, drop: { id: 'd1', branch: 'drop/l1/d1', paths: ['logo.svg'], at: 't', by: 'u1', state: 'conflict', conflicts: ['logo.svg'] }, said: 'logo.svg could not be merged into the story\'s checkout' })
    show(<RepositoryFiles projectId="p1" leafId="l1" title="Code for this story">{() => null}</RepositoryFiles>)
    const code = new File(['<svg/>'], 'logo.svg')
    await act(async () => { dropOn(screen.getByTestId('drop-target'), [code]) })
    await waitFor(() => expect(projectFilesApi.dropIntoRepository).toHaveBeenCalledWith('p1', { dir: '', leafId: 'l1' }, [{ path: 'logo.svg', file: code }], expect.any(Function)))
    expect(await screen.findByTestId('drop-outcome')).toHaveTextContent('logo.svg could not be merged into the story\'s checkout')
    expect(screen.getByTestId('drop-target')).toHaveAttribute('aria-label', 'Drop code to merge into this story\'s checkout')
  })
})

describe('the person\'s own files in Settings', () => {
  it('shows their files and the links they shared, with no server to choose', async () => {
    vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'notes.txt', path: 'notes.txt', type: 'file', size: 4 }])
    show(<OwnFiles />)
    expect(await screen.findByText('notes.txt')).toBeInTheDocument()
    expect(filesApi.listStoredFiles).toHaveBeenCalledWith({ kind: 'mine' }, '')
    expect(filesApi.listFileShares).toHaveBeenCalled()
    expect(screen.queryByRole('combobox', { name: /file server/ })).toBeNull()
  })
})
