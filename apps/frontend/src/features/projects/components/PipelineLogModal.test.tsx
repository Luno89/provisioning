import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import PipelineLogModal from './PipelineLogModal'
import { logSocket } from '../../../test/log-socket'
import { Queried } from '../../../test/queried'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api/projects', async (orig) => ({ ...(await orig<typeof import('../api/projects')>()), getPipelineLog: vi.fn() }))
const { getPipelineLog } = await import('../api/projects')

const shown = () => render(<PipelineLogModal runId="run-1" onClose={() => undefined} />, { wrapper: Queried })

describe('a build\'s log', () => {
  it('says it could not read the log rather than connecting for ever, and shows it once Koala answers', async () => {
    vi.mocked(getPipelineLog).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ content: 'Step 1/4 : FROM node' } as never)
    shown()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/Connecting to build log stream/)).toBeNull()
    await saysItCouldNotRead('build log', 'Request failed with status code 502', () => screen.findByText(/Step 1\/4/))
  })

  it('goes on as the build does, showing each line once though the server sends its last lines again, on joining and on reconnecting', async () => {
    const socket = logSocket()
    vi.mocked(getPipelineLog).mockResolvedValue({ content: 'Step 1/3\nStep 2/3\n' } as never)
    shown()
    await screen.findByText('Step 2/3')
    expect(socket.said).toEqual([['join-room', 'run-1']])
    const lines = () => screen.getAllByText(/^Step /).map((line) => line.textContent)
    socket.hears('log', 'Step 1/3\nStep 2/3\n')
    expect(lines()).toEqual(['Step 1/3', 'Step 2/3'])
    socket.reconnects()
    socket.hears('log', 'Step 2/3\nStep 3/3\n')
    expect(lines()).toEqual(['Step 1/3', 'Step 2/3', 'Step 3/3'])
  })
})
