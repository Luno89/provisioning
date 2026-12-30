import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as machinesApi from '../api'
import { machine } from '../testing/machine'
import { MachineAdd } from './MachineAdd'

vi.mock('../api', async (orig) => (await import('../../../test/mocked-module')).withMocked(orig<typeof machinesApi>, 'listLocalAgentDevices', 'createMachineJoinCode'))

const command = 'curl -fsSL https://koala.example/machine.sh | sh -s -- abc'

const show = (devices: unknown[] = []) => {
  vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue(devices as never)
  const onBack = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MachineAdd onBack={onBack} /></QueryClientProvider>)
  return { onBack, client }
}

const makeTheCommand = async () => {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Make the command' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Make the command' }))
}

describe('adding a machine', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(machinesApi.createMachineJoinCode).mockResolvedValue({ code: 'abc', command, expiresAt: '2026-10-15T13:00:00Z' })
  })

  it('is a page of its own under Machines, saying what the command does and needs before any is made', async () => {
    const { onBack } = show()
    expect(screen.getByRole('heading', { level: 1, name: 'Add a machine' })).toBeInTheDocument()
    expect(screen.getByText(/It needs Node\.js 20 or newer/)).toBeInTheDocument()
    expect(screen.getByText(/asks which folder Koala may work in/)).toBeInTheDocument()
    expect(machinesApi.createMachineJoinCode).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Machines' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('gives the one-line command that adds a machine, and says how long it works', async () => {
    show()
    await makeTheCommand()
    expect(await screen.findByText(command)).toBeDefined()
    expect(screen.getByText(/It works once, until/)).toBeDefined()
    expect(screen.getByText(/Don't paste it anywhere public/)).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Make the command' })).toBeNull()
  })

  it('copies the command, and says so', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    show()
    await makeTheCommand()
    fireEvent.click(await screen.findByRole('button', { name: 'Copy the command' }))
    expect(writeText).toHaveBeenCalledWith(command)
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('says it could not copy when the browser refuses, leaving the command to select by hand', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('denied') }) }, configurable: true })
    show()
    await makeTheCommand()
    fireEvent.click(await screen.findByRole('button', { name: 'Copy the command' }))
    expect(await screen.findByRole('button', { name: 'Could not copy' })).toBeInTheDocument()
    expect(screen.getByText(command)).toBeInTheDocument()
  })

  it('waits for the machine to run it, then names the machine that was not there before and opens it', async () => {
    const { client } = show([machine()])
    expect(screen.getByRole('button', { name: 'Make the command' })).toBeDisabled()
    await makeTheCommand()
    const steps = await screen.findByRole('list', { name: 'Adding the machine' })
    expect(within(steps).getByText('Command made')).toBeInTheDocument()
    expect(within(steps).getByText('Waiting for the machine to run it')).toBeInTheDocument()
    expect(steps).not.toHaveTextContent('My Laptop')

    vi.mocked(machinesApi.listLocalAgentDevices).mockResolvedValue([machine(), machine({ id: 'dev-2', name: 'attic' })] as never)
    await client.invalidateQueries({ queryKey: machinesApi.localAgentKeys.list() })
    expect(await within(steps).findByText('attic was added')).toBeInTheDocument()
    expect(within(steps).getByRole('link', { name: 'Open attic' })).toHaveAttribute('href', '#/machines/dev-2')
    expect(within(steps).queryByText('Waiting for the machine to run it')).toBeNull()
    expect(steps).not.toHaveTextContent('My Laptop was added')
  })

  it('says why the command could not be made, and makes none up', async () => {
    vi.mocked(machinesApi.createMachineJoinCode).mockRejectedValue({ response: { data: { error: 'root is not answering since 10:02' } } })
    show()
    await makeTheCommand()
    expect(await screen.findByRole('alert')).toHaveTextContent('root is not answering since 10:02')
    expect(screen.queryByRole('list', { name: 'Adding the machine' })).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make the command' })).toBeEnabled())
  })

  it('says it could not read the machines, since it cannot then tell when the new one joins', async () => {
    vi.mocked(machinesApi.listLocalAgentDevices).mockRejectedValue(new Error('Request failed with status code 500'))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MachineAdd onBack={vi.fn()} /></QueryClientProvider>)
    expect(await screen.findByRole('alert')).toHaveTextContent('Koala could not read its machines: Request failed with status code 500')
  })
})
