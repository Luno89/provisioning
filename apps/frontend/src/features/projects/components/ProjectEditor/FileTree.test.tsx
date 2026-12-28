import { describe, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { FileTree } from './FileTree'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/project-files.js', async (orig) => ({ ...(await orig<typeof import('../../api/project-files.js')>()), listProjectFiles: vi.fn() }))
const { listProjectFiles } = await import('../../api/project-files.js')

describe('a project\'s repository, as a tree of files', () => {
  it('says it could not read a folder, with Try again, and lists it once Koala answers', async () => {
    vi.mocked(listProjectFiles).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ path: '', entries: [{ name: 'README.md', path: 'README.md', type: 'file' }] } as never)
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><FileTree projectId="p1" activePath={null} onOpen={() => undefined} /></QueryClientProvider>)
    await saysItCouldNotRead('files in the repository', 'Request failed with status code 502', () => screen.findByText('README.md'))
  })
})
