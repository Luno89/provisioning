import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { saysItCouldNotRead } from '../../../test/read-failed'
import NoInstance from './NoInstance'
import { api } from '../../../api/client'

vi.mock('../../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../api/client')>()
  return { ...original, api: { get: vi.fn(), post: vi.fn() } }
})

const names: Record<string, object> = {
  '': { ok: false, suggestion: 'luno' },
  luno: { ok: true, address: 'https://luno.koala.dev' },
  'luno-x': { ok: false, problem: 'a name has no dashes' },
}

const renderPage = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><NoInstance hasInstance={false} onLogout={() => {}} /></QueryClientProvider>)
}

describe('choosing a name before bringing a machine in', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.get).mockImplementation(async (url: string, config?: { params?: unknown }) => {
      if (url === '/instances/mine') return { data: { instance: null } }
      if (url === '/my-machines') return { data: { koala: null, machines: [{ id: 'desk', name: 'desk', rootDir: '/x', createdAt: 't', online: true, meshIp: '100.64.0.7', koalaWanted: false, holdsKoala: false }] } }
      return { data: names[(config?.params as { name?: string } | undefined)?.name ?? ''] ?? { ok: false } }
    })
    vi.mocked(api.post).mockImplementation(async (url: string) => (url.endsWith('/koala') ? { data: { placing: true } } : { data: { code: 'c', command: 'curl -fsSL https://root/machine.sh | sh -s -- c', expiresAt: new Date().toISOString() } }))
  })

  it('suggests a name, refuses a bad one, and for a good one adds a machine that puts Koala on itself', async () => {
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Your Koala' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /^Koala/ })).toBeInTheDocument()
    expect(within(screen.getByRole('contentinfo')).getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    expect(within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Delete my account' })).toHaveAttribute('href', '#/remove-account')
    const field = await screen.findByDisplayValue('luno')
    expect(await screen.findByText('https://luno.koala.dev')).toBeInTheDocument()

    fireEvent.change(field, { target: { value: 'luno-x' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('no dashes')
    expect(screen.getByRole('button', { name: /Use my own machine/ })).toBeDisabled()

    fireEvent.change(field, { target: { value: 'luno' } })
    const make = screen.getByRole('button', { name: /Use my own machine/ })
    expect(make.className).toContain('bg-[var(--leaf-stem)]')
    await waitFor(() => expect(make).toBeEnabled())
    fireEvent.click(make)
    expect(await screen.findByRole('checkbox', { name: /Put my Koala on this machine/ })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: /Add a machine/ }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/my-machines/join-code', { koalaName: 'luno' }))
    expect(await screen.findByText('curl -fsSL https://root/machine.sh | sh -s -- c')).toBeInTheDocument()
    expect(await screen.findByText('Waiting for your machine to run the command and connect')).toBeInTheDocument()
  })

  it('says it could not read their instance rather than that they have none, and offers making one only once Try again reads that there is none', async () => {
    let failed = false
    const answers = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation(async (url: string, config?: { params?: unknown }) => {
      if (url === '/instances/mine' && !failed) { failed = true; throw new Error('Request failed with status code 503') }
      return answers(url, config)
    })
    renderPage()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText("You don't have an instance yet")).toBeNull()
    expect(screen.queryByRole('button', { name: /Use my own machine/ })).toBeNull()
    await saysItCouldNotRead('instance', 'Request failed with status code 503', () => screen.findByTestId('add-a-machine'))
  })

  it('says it could not check the name rather than leaving the name empty and the button off without a word, and checks it again on Try again', async () => {
    let failed = false
    const answers = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation(async (url: string, config?: { params?: unknown }) => {
      if (url === '/instances/name-check' && !failed) { failed = true; throw new Error('Request failed with status code 502') }
      return answers(url, config)
    })
    renderPage()
    await saysItCouldNotRead('check of this name', 'Request failed with status code 502', () => screen.findByText('https://luno.koala.dev'))
  })

  it('puts Koala on a machine already on the account', async () => {
    renderPage()
    await screen.findByText('https://luno.koala.dev')
    const make = screen.getByRole('button', { name: /Use my own machine/ })
    await waitFor(() => expect(make).toBeEnabled())
    fireEvent.click(make)
    fireEvent.click(await screen.findByRole('button', { name: 'Put Koala here' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/my-machines/desk/koala', { name: 'luno' }))
    expect(await screen.findByText('Your machine is putting Koala on itself')).toBeInTheDocument()
  })
})

describe('root\'s page when the owner\'s instance is not answering', () => {
  const mineNotAnswering = () => {
    vi.clearAllMocks()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/instances/mine') return { data: { instance: { id: 'inst-1', status: 'ready', url: 'https://luno.koala.dev', name: 'luno', watch: { notifyWhenUnreachable: true, reach: { reachable: false, unreachableSince: '2026-10-29T10:00:00.000Z', toldDown: true } } } } }
      return { data: { ok: false } }
    })
  }

  it('says so instead of sending them on, offers to try anyway, and switches the emails', async () => {
    mineNotAnswering()
    const put = vi.fn(async () => ({ data: { notifyWhenUnreachable: false } }))
    ;(api as unknown as { put: typeof put }).put = put
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><NoInstance hasInstance unreachableSince="2026-10-29T10:00:00.000Z" onLogout={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('Your instance is not answering')).toBeInTheDocument()
    expect(screen.queryByText(/Taking you to your instance/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Try to open it anyway' })).toHaveAttribute('href', expect.stringMatching(/\/identity\/go$/))
    fireEvent.click(await screen.findByRole('checkbox', { name: /Email me when my instance stops answering/ }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/instances/mine/watch', { notifyWhenUnreachable: false }))
  })

  it('says it could not read whether root emails them while it is down, rather than leaving the switch out, and shows it once Try again reads it', async () => {
    mineNotAnswering()
    const answers = vi.mocked(api.get).getMockImplementation()!
    let failed = false
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/instances/mine' && !failed) { failed = true; throw new Error('Request failed with status code 500') }
      return answers(url)
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><NoInstance hasInstance unreachableSince="2026-10-29T10:00:00.000Z" onLogout={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('Your instance is not answering')).toBeInTheDocument()
    await saysItCouldNotRead('instance', 'Request failed with status code 500', () => screen.findByRole('checkbox', { name: /Email me when my instance stops answering/ }))
  })

  it('says why root no longer sends anyone to it when root knows, rather than guessing the machine is off', async () => {
    mineNotAnswering()
    const why = 'your Koala\'s machine desk is not on your private network: Koala\'s private network no longer gives 100.64.0.9 to one of your machines, so Koala stopped trusting it as this machine\'s address'
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><NoInstance hasInstance unreachableSince="2026-10-29T10:00:00.000Z" signInWaiting={why} onLogout={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('Your instance is not answering')).toBeInTheDocument()
    expect(screen.getByText(why)).toBeInTheDocument()
    expect(screen.queryByText(/that machine may be off, asleep or offline/)).toBeNull()
  })
})

describe('root\'s page offering the person\'s machines when their Koala cannot be reached', () => {
  const holdingDesk = { koala: { machineId: 'desk', status: 'ready' }, joins: [], machines: [{ id: 'desk', name: 'desk', rootDir: '/x', createdAt: 't', online: false, meshIp: '100.64.0.7', koalaWanted: false, holdsKoala: true }] }
  const joinCode = { code: 'c', command: 'curl -fsSL https://root/machine.sh | sh -s -- c', expiresAt: new Date().toISOString() }
  const machinesAnswer = (mine: object = holdingDesk, posted: object = joinCode) => {
    vi.clearAllMocks()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/instances/mine') return { data: { instance: { id: 'inst-1', status: 'ready', url: 'https://luno.koala.dev', name: 'luno', watch: { notifyWhenUnreachable: true } } } }
      if (url === '/my-machines') return { data: mine }
      return { data: { ok: false } }
    })
    vi.mocked(api.post).mockResolvedValue({ data: posted })
  }
  const notRegistered = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(<QueryClientProvider client={client}><NoInstance hasInstance signInWaiting="your Koala has not registered at root yet" onLogout={() => {}} /></QueryClientProvider>)
  }

  it('lists the machine that holds it and makes the command to run there again, when it is not answering', async () => {
    machinesAnswer()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><NoInstance hasInstance unreachableSince="2026-10-29T10:00:00.000Z" onLogout={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('holds your Koala')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Add a machine/ }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/my-machines/join-code', {}))
    expect(await screen.findByText('curl -fsSL https://root/machine.sh | sh -s -- c')).toBeInTheDocument()
  })

  it('lists the machine that holds it when it has not registered at root', async () => {
    machinesAnswer()
    notRegistered()
    expect(await screen.findByText('holds your Koala')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Add a machine/ })).toBeInTheDocument()
  })

  it('shows each machine with whether it is online and what happened to Koala on it, and tries putting Koala on the one that holds it again', async () => {
    machinesAnswer({
      koala: { machineId: 'desk', status: 'ready', install: { machineId: 'desk', state: 'failed', title: 'Koala\'s setup', why: 'the setup job ended: no room left on the disk' } },
      joins: [],
      machines: [
        { ...holdingDesk.machines[0], online: true },
        { id: 'lab', name: 'lab', rootDir: '/y', createdAt: 't', online: false, meshIp: '100.64.0.8', koalaWanted: false, holdsKoala: false },
      ],
    }, { placing: true })
    notRegistered()
    const machines = await screen.findByTestId('my-machines')
    const desk = (await within(machines).findByText('desk')).closest('li')!
    const lab = within(machines).getByText('lab').closest('li')!
    expect(within(desk).getByLabelText('online')).toBeInTheDocument()
    expect(within(desk).getByText('holds your Koala')).toBeInTheDocument()
    expect(within(desk).getByRole('alert')).toHaveTextContent('Koala could not be put here at Koala\'s setup')
    expect(within(desk).getByRole('alert')).toHaveTextContent('the setup job ended: no room left on the disk')
    expect(within(lab).getByLabelText('offline')).toBeInTheDocument()
    expect(within(lab).queryByText('holds your Koala')).toBeNull()
    expect(within(lab).queryByRole('button', { name: 'Put Koala here' })).toBeNull()
    const again = within(desk).getByRole('button', { name: 'Try again' })
    await waitFor(() => expect(again).toBeEnabled())
    fireEvent.click(again)
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/my-machines/desk/koala', { name: 'luno' }))
  })
})

describe('root\'s page when the owner\'s instance has not registered at root', () => {
  it('says so instead of sending them on', async () => {
    vi.clearAllMocks()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/instances/mine') return { data: { instance: { id: 'inst-1', status: 'ready', url: 'https://luno.koala.dev', name: 'luno' } } }
      return { data: { ok: false } }
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><NoInstance hasInstance signInWaiting="your Koala has not registered at root yet; it does so as it starts, with the code root gave it when it was put on your machine" onLogout={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('Your Koala is not ready for sign-in yet')).toBeInTheDocument()
    expect(screen.getByText(/your Koala has not registered at root yet; it does so as it starts, with the code root gave it when it was put on your machine/)).toBeInTheDocument()
    expect(screen.queryByText(/Taking you to your instance/)).toBeNull()
  })
})
