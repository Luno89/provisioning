import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as machinesApi from '../../../machines/api'
import { machine } from '../../../machines/testing/machine'
import { FilesPlace } from './FilesPlace'

vi.mock('../../../machines/api', async (orig) => (await import('../../../../test/mocked-module')).withMocked(orig<typeof machinesApi>, 'listLocalAgentDevices'))

const show = (folder: { deviceId: string; path?: string }) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <FilesPlace folder={folder} />
  </QueryClientProvider>,
)

describe('where a folder project\'s files are kept', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue([machine({ rootDir: '/home/me/work' })])
  })

  it('names the folder and the machine, says Koala\'s own work does not go there, and offers nothing to pick', async () => {
    show({ deviceId: 'dev-1', path: 'notes' })
    expect(await screen.findByText('/home/me/work/notes')).toBeInTheDocument()
    expect(screen.getByTestId('files-place')).toHaveTextContent('The Files page reads and changes /home/me/work/notes on My Laptop. Koala\'s own work does not go into that folder: it goes to a repository Koala keeps for the plan.')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('names the machine\'s own folder when the project has no folder of its own in it', async () => {
    show({ deviceId: 'dev-1' })
    expect(await screen.findByText('/home/me/work')).toBeInTheDocument()
  })

  it('says so when the machine is no longer among the person\'s', async () => {
    show({ deviceId: 'gone' })
    expect(await screen.findByText('Its files are in a folder on a machine that is no longer among yours, so the Files page cannot read them.')).toBeInTheDocument()
  })

  it('says it could not read the machines rather than that the machine is gone', async () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show({ deviceId: 'dev-1' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its machines: Request failed with status code 502')
    expect(screen.queryByText(/no longer among yours/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('/home/me/work')).toBeInTheDocument()
  })
})
