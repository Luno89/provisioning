import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { API_BASE } from '../../../api/client'
import * as filesApi from '../api/files'
import GifPicker from './GifPicker'

vi.mock('../api/files', async (orig) => ({ ...(await orig<typeof filesApi>()), listOwnGifs: vi.fn(), removeOwnGif: vi.fn() }))

const party = { id: 'g1', name: 'party.gif', size: 2048, addedAt: '2026-12-29T10:00:00Z' }
const wave = { id: 'g2', name: 'wave.gif', size: 1024, addedAt: '2026-12-28T10:00:00Z' }

const refusal = (error: string) => Object.assign(new Error('500'), { response: { data: { error } } })

const shown = () => {
  const onPick = vi.fn()
  const onUpload = vi.fn()
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><GifPicker onPick={onPick} onUpload={onUpload} /></QueryClientProvider>)
  return { onPick, onUpload }
}

beforeEach(() => { vi.clearAllMocks() })

describe('picking a gif', () => {
  it('offers the person\'s own gifs, playing from Koala, and gives back the one picked', async () => {
    vi.mocked(filesApi.listOwnGifs).mockResolvedValue([party, wave])
    const { onPick } = shown()
    fireEvent.click(await screen.findByRole('button', { name: 'Post wave.gif' }))
    expect(onPick).toHaveBeenCalledWith(wave)
    expect(screen.getByRole('img', { name: 'party.gif' })).toHaveAttribute('src', `${API_BASE}/files/stored/g1?inline=1`)
  })

  it('uploads one from the device, saying first how large it may be', async () => {
    vi.mocked(filesApi.listOwnGifs).mockResolvedValue([])
    const { onUpload } = shown()
    expect(await screen.findByText('You have no gifs yet. One you upload is kept here to post again.')).toBeInTheDocument()
    expect(screen.getByText('Up to 25.0 MB')).toBeInTheDocument()
    const file = new File(['GIF89a'], 'new.gif', { type: 'image/gif' })
    const box = screen.getByLabelText('A gif to upload')
    expect(box).toHaveAttribute('accept', 'image/gif,.gif')
    const asked = vi.spyOn(box, 'click')
    fireEvent.click(screen.getByRole('button', { name: 'Upload a gif' }))
    expect(asked).toHaveBeenCalledOnce()
    fireEvent.change(box, { target: { files: [file] } })
    expect(onUpload).toHaveBeenCalledWith([{ path: 'new.gif', file }])
  })

  it('takes one off the list, and says why when it could not', async () => {
    vi.mocked(filesApi.listOwnGifs).mockResolvedValueOnce([party, wave]).mockResolvedValue([wave])
    vi.mocked(filesApi.removeOwnGif).mockRejectedValueOnce(refusal('Mongo is down.')).mockResolvedValue({ id: 'g1' })
    shown()
    const remove = await screen.findByRole('button', { name: 'Remove party.gif from your gifs' })
    fireEvent.click(remove)
    expect(await screen.findByRole('alert')).toHaveTextContent('Mongo is down.')
    expect(screen.getByRole('img', { name: 'party.gif' })).toBeInTheDocument()
    fireEvent.click(remove)
    await waitFor(() => expect(screen.queryByRole('img', { name: 'party.gif' })).toBeNull())
    expect(screen.getByRole('img', { name: 'wave.gif' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says why the list could not be read, never that it is empty', async () => {
    vi.mocked(filesApi.listOwnGifs).mockRejectedValue(refusal('Mongo is down.'))
    shown()
    expect(await screen.findByRole('alert')).toHaveTextContent('Your gifs could not be read: Mongo is down.')
    expect(screen.queryByText(/You have no gifs yet/)).toBeNull()
  })
})
