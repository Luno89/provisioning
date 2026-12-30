import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useShellStore } from '../../platform'
import * as ordersApi from '../api/server-orders'
import * as vpsApi from '../api/vps-catalog'
import * as platformApi from '../../platform/api'
import { SITE_BASE } from '../../../api/client'
import { DEBOUNCE_MS } from '../../../shared/lib/use-debounce'
import { HostKoala, OrderDetail, QuoteCard, SignInChoices, ZoneLine } from './HostKoala'
import { saysItCouldNotRead } from '../../../test/read-failed'
import * as credentialsApi from '../api/credentials'

vi.mock('../api/server-orders', async (importOriginal) => ({
  ...(await importOriginal<typeof ordersApi>()),
  listServerOrders: vi.fn(),
  getServerOrder: vi.fn(),
  quoteServer: vi.fn(),
  buyServer: vi.fn(),
  cancelServerOrder: vi.fn(),
  revealSetupCode: vi.fn(),
  revealSshKey: vi.fn(),
  downloadRecoveryKit: vi.fn(),
  askBackupsAgain: vi.fn(),
  takeOverServer: vi.fn(),
  sayKeyInstalled: vi.fn(),
  checkZones: vi.fn(),
  listRootSignInProviders: vi.fn(),
}))
vi.mock('../api/vps-catalog', async (importOriginal) => ({ ...(await importOriginal<typeof vpsApi>()), getVpsCatalog: vi.fn() }))
vi.mock('../api/credentials', async (importOriginal) => ({ ...(await importOriginal<typeof credentialsApi>()), listDnsProviders: vi.fn(async () => []) }))
vi.mock('../../platform/api', async (importOriginal) => ({ ...(await importOriginal<typeof platformApi>()), getMe: vi.fn() }))

const fillTheOrder = (): void => {
  fireEvent.change(document.getElementById('host-koala-plan')!, { target: { value: 'ovh:vps-2027-model2' } })
  fireEvent.change(document.getElementById('host-koala-datacenter')!, { target: { value: 'SYD' } })
  fireEvent.change(document.getElementById('host-koala-domain')!, { target: { value: 'nowrinkles.dev' } })
  fireEvent.change(document.getElementById('host-koala-ingress')!, { target: { value: 'nowrinkles.app' } })
  fireEvent.change(document.getElementById('host-koala-email')!, { target: { value: 'me@example.com' } })
}

async function withTypingSettled(test: (typed: (typing: () => void) => Promise<void>) => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  try {
    await test(async (typing) => {
      typing()
      await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS) })
    })
  } finally {
    vi.useRealTimers()
  }
}

const order: ordersApi.ServerOrder = {
  id: 'o1', provider: 'ovh', purpose: 'root', subsidiary: 'AU', planCode: 'vps-2027-model2', planLabel: 'VPS-2 2027', datacenter: 'SYD',
  domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', acmeEmail: 'me@example.com', dns: { domain: 'cloudflare', ingress: 'porkbun' },
  quote: { currency: 'AUD', withoutTax: 14, tax: 1.4, withTax: 15.4, monthly: 14, setupFee: 0, lines: [{ description: 'VPS-2 2027', amount: 14 }], contracts: [{ name: 'General Terms', url: 'https://example.ovh/terms.pdf' }] },
  signIn: [], quotedAt: 'x', state: 'quoted', said: 'Priced', hasSetupCode: false, hasSshKey: false, recoveryKit: 'none', createdAt: 'x', updatedAt: 'x',
}

const signInProviders = (domain: string): ordersApi.RootSignInProvider[] => [
  {
    id: 'google', label: 'Google', register: { url: 'https://console.cloud.google.com/apis/credentials', how: 'Create an OAuth client ID.' },
    fields: [
      { key: 'clientId', label: 'Client ID', env: 'GOOGLE_CLIENT_ID', secret: false, optional: false, placeholder: '' },
      { key: 'clientSecret', label: 'Client secret', env: 'GOOGLE_CLIENT_SECRET', secret: true, optional: false, placeholder: '' },
    ],
    ...(domain ? { redirectUri: `https://app.${domain}/api/auth/provider/google/callback` } : {}),
  },
  {
    id: 'sso', label: 'A provider added later', register: { how: 'Register a client at your provider.' },
    fields: [
      { key: 'issuer', label: 'Issuer', env: 'SSO_ISSUER', secret: false, optional: false, placeholder: 'https://login.example.com' },
      { key: 'clientId', label: 'Client ID', env: 'SSO_CLIENT_ID', secret: false, optional: false, placeholder: '' },
      { key: 'clientSecret', label: 'Client secret', env: 'SSO_CLIENT_SECRET', secret: true, optional: false, placeholder: '' },
    ],
  },
]

const sydneyOnly: Awaited<ReturnType<typeof vpsApi.getVpsCatalog>> = {
  offers: [{ id: 'ovh:vps-2027-model2', provider: 'ovh', planId: 'vps-2027-model2', label: 'VPS-2 2027', vcpu: 4, cpuType: 'shared', arch: 'x86', ramGb: 8, diskGb: 75, priceMonthly: 14, currency: 'AUD', taxIncluded: false, hourlyBilling: false, locations: ['SYD'], pricePerGbRam: 1.75 }],
  sources: [], fetchedAt: 'x',
}

const wrap = (children: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(ordersApi.listRootSignInProviders).mockImplementation(async (domain) => signInProviders(domain))
  useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true } } as never })
})

describe('the price card', () => {
  it('shows what is charged now, the monthly price and the contracts, and buys only after they are accepted, at that total', async () => {
    vi.mocked(ordersApi.buyServer).mockResolvedValue({ ...order, state: 'bought', said: 'Bought' })
    const bought = vi.fn()
    wrap(<QuoteCard order={order} onBought={bought} />)
    expect(screen.getByText('15.40 AUD')).toBeTruthy()
    expect(screen.getByText('14.00 AUD')).toBeTruthy()
    expect(screen.getByRole('link', { name: /General Terms/ }).getAttribute('href')).toBe('https://example.ovh/terms.pdf')
    const buy = screen.getByRole('button', { name: 'Buy for 15.40 AUD' }) as HTMLButtonElement
    expect(buy.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(buy.disabled).toBe(false)
    fireEvent.click(buy)
    await waitFor(() => expect(ordersApi.buyServer).toHaveBeenCalledWith('o1', 15.4))
    await waitFor(() => expect(bought).toHaveBeenCalled())
  })

  it('cancels a quote without buying', async () => {
    vi.mocked(ordersApi.cancelServerOrder).mockResolvedValue({ ...order, state: 'quote-cancelled', said: 'Cancelled' })
    wrap(<QuoteCard order={order} onBought={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(ordersApi.cancelServerOrder).toHaveBeenCalledWith('o1'))
    expect(ordersApi.buyServer).not.toHaveBeenCalled()
  })
})

describe('a bought server', () => {
  it('follows the order, then opens root and shows the setup code once', async () => {
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue({ ...order, state: 'ready', said: 'Root is running at https://app.nowrinkles.dev, on v2026.10.29.', orderId: 123456, ip: '203.0.113.7', hasSetupCode: true, hasSshKey: true, log: ['bootstrap done'] })
    vi.mocked(ordersApi.revealSetupCode).mockResolvedValue('0123456789abcdef0123456789abcdef')
    wrap(<OrderDetail id="o1" />)
    expect(await screen.findByText(/Root is running/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /Open root/ }).getAttribute('href')).toBe('https://app.nowrinkles.dev')
    expect(screen.getByTestId('server-order-log').textContent).toContain('bootstrap done')
    fireEvent.click(screen.getByRole('button', { name: /Show the setup code/ }))
    expect(await screen.findByText('0123456789abcdef0123456789abcdef')).toBeTruthy()
  })

  it('says it could not read the order with Try again, and follows it once it reads it', async () => {
    vi.mocked(ordersApi.getServerOrder).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue({ ...order, state: 'waiting-check', said: 'Waiting for OVHcloud to check the order', orderId: 123456 })
    wrap(<OrderDetail id="o1" />)
    await saysItCouldNotRead('server order', 'Request failed with status code 500', () => screen.findByText('Waiting for OVHcloud to check the order'))
  })

  it('offers to stop following while OVHcloud checks the order, and stops following it on a click', async () => {
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue({ ...order, state: 'waiting-check', said: 'Waiting for OVHcloud to check the order', orderId: 123456 })
    vi.mocked(ordersApi.cancelServerOrder).mockClear().mockResolvedValue({ ...order, state: 'quote-cancelled', said: 'Cancelled' })
    wrap(<OrderDetail id="o1" />)
    expect(await screen.findByText(/Waiting for OVHcloud to check/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop following' }))
    await waitFor(() => expect(ordersApi.cancelServerOrder).toHaveBeenCalledWith('o1'))
  })
})

describe('a server taken over', () => {
  const COMMAND = "install -d -m 700 /root/.ssh && touch /root/.ssh/authorized_keys && echo 'ssh-ed25519 AAAAC3Nza koala-root-o1' >> /root/.ssh/authorized_keys"
  const { planCode: _plan, planLabel: _label, datacenter: _datacenter, subsidiary: _subsidiary, quote: _quote, quotedAt: _quotedAt, ...unbought } = order
  const waiting: ordersApi.ServerOrder = {
    ...unbought,
    state: 'waiting-key', said: 'Waiting for you to run the command below on the server as root, then press "I ran it"', ip: '51.68.10.20', hasSshKey: true,
    takeOver: { address: '51.68.10.20', command: COMMAND },
  }

  it('shows the one command to run on the server as root, and checks the server when the person says they ran it', async () => {
    const checking = { ...waiting, state: 'checking-server' as const, said: 'Signing in to the server with Koala\'s key and checking it' }
    vi.mocked(ordersApi.getServerOrder).mockResolvedValueOnce(waiting).mockResolvedValue(checking)
    vi.mocked(ordersApi.sayKeyInstalled).mockResolvedValue(checking)
    wrap(<OrderDetail id="o1" />)
    expect((await screen.findByTestId('take-over-command')).textContent).toBe(COMMAND)
    expect(screen.getByTestId('server-order').textContent).toContain('51.68.10.20')
    fireEvent.click(screen.getByRole('button', { name: 'I ran it' }))
    await waitFor(() => expect(ordersApi.sayKeyInstalled).toHaveBeenCalledWith('o1'))
    expect(await screen.findByText(/Signing in to the server with Koala's key/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'I ran it' })).toBeNull()
    expect(screen.queryByTestId('take-over-command')).toBeNull()
  })

  it('says why the server was refused and lets the person say they ran it again', async () => {
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue({ ...waiting, said: '51.68.10.20 runs Ubuntu 24.04.1 LTS, and root runs on AlmaLinux 10. Koala wipes nothing: reinstall the server with AlmaLinux 10 yourself, run the command again, then press "I ran it" again.' })
    vi.mocked(ordersApi.sayKeyInstalled).mockRejectedValue(Object.assign(new Error('refused'), { response: { status: 409, data: { error: 'This order is signing in to the server, not waiting for the command on the server.' } } }))
    wrap(<OrderDetail id="o1" />)
    expect(await screen.findByText(/runs Ubuntu 24\.04\.1 LTS/)).toBeTruthy()
    expect(screen.getByTestId('take-over-command').textContent).toBe(COMMAND)
    fireEvent.click(screen.getByRole('button', { name: 'I ran it' }))
    expect(await screen.findByText('This order is signing in to the server, not waiting for the command on the server.')).toBeTruthy()
  })

  it('names a taken-over server by its address, with no OVHcloud order', async () => {
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue({ ...waiting, state: 'dns', said: 'Pointing the domains at the server', takeOver: { address: '51.68.10.20', hostKey: 'ssh-ed25519 AAAAC3HOST' } })
    wrap(<OrderDetail id="o1" />)
    expect(await screen.findByText('Your server at 51.68.10.20 · nowrinkles.dev')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'I ran it' })).toBeNull()
    expect(screen.queryByText(/OVHcloud order/)).toBeNull()
  })
})

describe('root\'s backups and recovery kit', () => {
  const ready: ordersApi.ServerOrder = {
    ...order, state: 'ready', said: 'Root is running at https://app.nowrinkles.dev, on v2026.12.10.', ip: '203.0.113.7',
    backups: { state: 'on', said: 'Backups are on: every night at 03:30 to s3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-o1. The first is snapshot 4f2a9c1e at 2026-12-11T10:00:00Z.', at: 'x', repository: 's3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-o1' },
    recoveryKit: 'not-downloaded', recoveryKitMadeAt: '2026-12-11T10:05:00.000Z',
  }

  it('says what root\'s backups are doing, and why when they wait or were refused', async () => {
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue({ ...ready, backups: { state: 'waiting', said: 'Your OVHcloud account has no Public Cloud project, where Object Storage lives.', at: 'x' }, recoveryKit: 'none' })
    wrap(<OrderDetail id="o1" />)
    expect((await screen.findByTestId('server-order-backups')).textContent).toContain('no Public Cloud project')
  })

  it('tries root\'s backups again when the person asks, only while they wait on them', async () => {
    const waiting = { ...ready, backups: { state: 'waiting' as const, said: 'Your OVHcloud account has no Public Cloud project, where Object Storage lives.', at: 'x' }, recoveryKit: 'none' as const }
    vi.mocked(ordersApi.getServerOrder).mockResolvedValueOnce(waiting).mockResolvedValue({ ...waiting, backups: { state: 'making', said: 'Trying root\'s backups again, as you asked', at: 'y' } })
    vi.mocked(ordersApi.askBackupsAgain).mockResolvedValue({ ...waiting, backups: { state: 'making', said: 'Trying root\'s backups again, as you asked', at: 'y' } })
    wrap(<OrderDetail id="o1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Try the backups again' }))
    await waitFor(() => expect(ordersApi.askBackupsAgain).toHaveBeenCalledWith('o1'))
    await waitFor(() => expect(screen.getByTestId('server-order-backups').textContent).toContain('again, as you asked'))
    expect(screen.queryByRole('button', { name: 'Try the backups again' })).toBeNull()
  })

  it('says the recovery kit is not downloaded, and downloads it only with the password, then says it was', async () => {
    useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true }, confirmWith: 'password' } as never })
    vi.mocked(ordersApi.getServerOrder).mockResolvedValueOnce(ready).mockResolvedValue({ ...ready, recoveryKit: 'downloaded', recoveryKitDownloadedAt: '2026-12-11T11:00:00.000Z' })
    vi.mocked(ordersApi.downloadRecoveryKit).mockRejectedValueOnce(Object.assign(new Error('refused'), { response: { status: 403, data: { error: 'That is not your password' } } }))
      .mockResolvedValue({ fileName: 'koala-recovery-kit-nowrinkles.dev-2026-12-11.json', text: '{"format":"koala-recovery-kit"}\n' })
    const saved: { name: string; size: number }[] = []
    const createObjectURL = vi.fn((blob: Blob) => { saved.push({ name: '', size: blob.size }); return 'blob:kit' })
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved[saved.length - 1]!.name = this.download })
    try {
      wrap(<OrderDetail id="o1" />)
      expect((await screen.findByTestId('recovery-kit')).textContent).toContain('Recovery kit not downloaded')
      const download = screen.getByRole('button', { name: 'Download the recovery kit' }) as HTMLButtonElement
      expect(download.disabled).toBe(true)
      fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'a-guess' } })
      fireEvent.click(download)
      expect(await screen.findByText('That is not your password')).toBeTruthy()
      fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'the-password' } })
      fireEvent.click(download)
      await waitFor(() => expect(ordersApi.downloadRecoveryKit).toHaveBeenLastCalledWith('o1', { password: 'the-password' }))
      await waitFor(() => expect(saved).toEqual([{ name: 'koala-recovery-kit-nowrinkles.dev-2026-12-11.json', size: 32 }]))
      expect(await screen.findByText(/Recovery kit downloaded/)).toBeTruthy()
    } finally {
      clicks.mockRestore()
    }
  })

  it('on an instance, asks the person to sign in again through root and back to this page, then downloads with that sign-in and asks again after', async () => {
    window.location.hash = '#/machines/rent'
    const until = Date.now() + 5 * 60_000
    useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true }, confirmWith: 'root-sign-in' } as never })
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue(ready)
    vi.mocked(ordersApi.downloadRecoveryKit).mockResolvedValue({ fileName: 'koala-recovery-kit-nowrinkles.dev-2026-12-11.json', text: '{"format":"koala-recovery-kit"}\n' })
    vi.mocked(platformApi.getMe).mockResolvedValue({ id: 'op', email: 'op@example.com', permissions: { administer: true } as never, confirmWith: 'root-sign-in' })
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:kit'), revokeObjectURL: vi.fn() })
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    try {
      const { unmount } = wrap(<OrderDetail id="o1" />)
      await screen.findByTestId('recovery-kit')
      expect(screen.queryByLabelText('Your password')).toBeNull()
      expect(screen.getByText('Sign in again through root to confirm this; it counts once, for five minutes')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'Sign in again to confirm' }).getAttribute('href')).toBe(`${SITE_BASE}/api/auth/oidc/start?confirm=1&next=%2Fmachines%2Frent`)
      expect((screen.getByRole('button', { name: 'Download the recovery kit' }) as HTMLButtonElement).disabled).toBe(true)
      unmount()

      useShellStore.setState({ user: { id: 'op', email: 'op@example.com', permissions: { administer: true }, confirmWith: 'root-sign-in', confirmedUntil: until } as never })
      wrap(<OrderDetail id="o1" />)
      expect(await screen.findByText(/You signed in again through root/)).toBeTruthy()
      expect(screen.queryByRole('link', { name: 'Sign in again to confirm' })).toBeNull()
      const download = screen.getByRole('button', { name: 'Download the recovery kit' }) as HTMLButtonElement
      expect(download.disabled).toBe(false)
      fireEvent.click(download)
      await waitFor(() => expect(ordersApi.downloadRecoveryKit).toHaveBeenLastCalledWith('o1', {}))
      await waitFor(() => expect(useShellStore.getState().user?.confirmedUntil).toBeUndefined())
      expect(await screen.findByRole('link', { name: 'Sign in again to confirm' })).toBeTruthy()
    } finally {
      clicks.mockRestore()
      window.location.hash = ''
    }
  })

  it('says why no kit was made when root lacked a setting', async () => {
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue({ ...ready, recoveryKit: 'refused', recoveryKitSaid: 'Root\'s .env holds no PAYLOAD_KEY, so Koala made no recovery kit.' })
    wrap(<OrderDetail id="o1" />)
    expect((await screen.findByTestId('recovery-kit')).textContent).toContain('holds no PAYLOAD_KEY')
    expect(screen.queryByRole('button', { name: 'Download the recovery kit' })).toBeNull()
  })
})

describe('the page', () => {
  it('is the operator\'s alone', () => {
    useShellStore.setState({ user: { id: 'u', email: 'u@example.com', permissions: { administer: false } } as never })
    vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
    vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue({ offers: [], sources: [], fetchedAt: 'x' })
    wrap(<HostKoala />)
    expect(screen.getByText(/Only the operator of this server/)).toBeTruthy()
  })

  it('prices the plan and datacenter picked with both domains', async () => {
    vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
    vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue({
      offers: [{ id: 'ovh:vps-2027-model2', provider: 'ovh', planId: 'vps-2027-model2', label: 'VPS-2 2027', vcpu: 4, cpuType: 'shared', arch: 'x86', ramGb: 8, diskGb: 75, priceMonthly: 14, currency: 'AUD', taxIncluded: false, hourlyBilling: false, locations: ['SGP', 'SYD'], pricePerGbRam: 1.75 }],
      sources: [], fetchedAt: 'x',
    })
    vi.mocked(ordersApi.quoteServer).mockResolvedValue(order)
    wrap(<HostKoala />)
    await screen.findByRole('option', { name: /VPS-2 2027/ })
    fillTheOrder()
    fireEvent.click(screen.getByRole('button', { name: 'Price it' }))
    await waitFor(() => expect(ordersApi.quoteServer).toHaveBeenCalledWith({ planCode: 'vps-2027-model2', planLabel: 'VPS-2 2027', datacenter: 'SYD', domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', acmeEmail: 'me@example.com' }))
    expect(ordersApi.buyServer).not.toHaveBeenCalled()
  })

  it('takes over a server the person names instead of buying one, with the same domains, email and sign-in', async () => {
    await withTypingSettled(async (typingSettled) => {
      vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
      vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue({ offers: [], sources: [], fetchedAt: 'x' })
      const taken: ordersApi.ServerOrder = { ...order, state: 'waiting-key', said: 'Waiting', takeOver: { address: '51.68.10.20', command: 'install' } }
      vi.mocked(ordersApi.takeOverServer).mockResolvedValue(taken)
      vi.mocked(ordersApi.getServerOrder).mockResolvedValue(taken)
      wrap(<HostKoala />)
      fireEvent.click(screen.getByRole('radio', { name: /Take over a server you have/ }))
      expect(document.getElementById('host-koala-plan')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Price it' })).toBeNull()
      const takeOver = screen.getByRole('button', { name: 'Take it over' }) as HTMLButtonElement
      expect(takeOver.disabled).toBe(true)
      await typingSettled(() => {
        fireEvent.change(document.getElementById('host-koala-address')!, { target: { value: '51.68.10.20' } })
        fireEvent.change(document.getElementById('host-koala-domain')!, { target: { value: 'nowrinkles.dev' } })
        fireEvent.change(document.getElementById('host-koala-ingress')!, { target: { value: 'nowrinkles.app' } })
        fireEvent.change(document.getElementById('host-koala-email')!, { target: { value: 'me@example.com' } })
      })
      expect(screen.getByText(/Nothing on the server is wiped/)).toBeTruthy()
      fireEvent.click(takeOver)
      await waitFor(() => expect(ordersApi.takeOverServer).toHaveBeenCalledWith({ address: '51.68.10.20', domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', acmeEmail: 'me@example.com' }))
      expect(ordersApi.quoteServer).not.toHaveBeenCalled()
      expect(await screen.findByTestId('server-order')).toBeTruthy()
    })
  })

  it('goes back to pricing a server when the person picks buying again', async () => {
    vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
    vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue({ offers: [], sources: [], fetchedAt: 'x' })
    wrap(<HostKoala />)
    fireEvent.click(screen.getByRole('radio', { name: /Take over a server you have/ }))
    expect(screen.getByText('Take over a server')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /Buy a server from OVHcloud/ }))
    expect(screen.getByText('Price a server')).toBeTruthy()
    expect(document.getElementById('host-koala-plan')).toBeTruthy()
    expect(document.getElementById('host-koala-address')).toBeNull()
    expect(screen.getByRole('button', { name: 'Price it' })).toBeTruthy()
  })

  it('lists root\'s servers by name and domain with what each is doing, leaves a price out, and opens the one picked', async () => {
    const taken: ordersApi.ServerOrder = { ...order, id: 'o2', state: 'dns', said: 'Pointing the domains at the server', ip: '51.68.10.20', takeOver: { address: '51.68.10.20', hostKey: 'ssh-ed25519 AAAAHOST' } }
    vi.mocked(ordersApi.listServerOrders).mockResolvedValue([{ ...order, id: 'o3', domain: 'priced.dev' }, taken])
    vi.mocked(ordersApi.getServerOrder).mockResolvedValue(taken)
    vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue({ offers: [], sources: [], fetchedAt: 'x' })
    wrap(<HostKoala />)
    const listed = await screen.findByRole('button', { name: /Your server at 51\.68\.10\.20 · nowrinkles\.dev/ })
    expect(listed.textContent).toContain('Pointing the domains at the server')
    expect(screen.queryByRole('button', { name: /priced\.dev/ })).toBeNull()
    fireEvent.click(listed)
    await waitFor(() => expect(ordersApi.getServerOrder).toHaveBeenCalledWith('o2'))
    expect(await screen.findByTestId('server-order')).toBeTruthy()
  })

  it.each([
    ['server orders', () => vi.mocked(ordersApi.listServerOrders), () => screen.findByText('None yet.')],
    ['OVHcloud plans', () => vi.mocked(vpsApi.getVpsCatalog), () => screen.findByRole('option', { name: /VPS-2 2027/ })],
    ['sign-in providers', () => vi.mocked(ordersApi.listRootSignInProviders), () => screen.findByTestId('sign-in-sso')],
  ] as const)('says it could not read its %s with Try again, rather than offering nothing, and shows them once it reads them', async (what, read, shown) => {
    vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
    vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue(sydneyOnly)
    read().mockRejectedValueOnce(new Error('Request failed with status code 502'))
    wrap(<HostKoala />)
    await saysItCouldNotRead(what, 'Request failed with status code 502', shown)
  })

  it('says it could not read who serves the domains\' DNS rather than showing nothing, and shows each zone once Try again reads them', async () => {
    await withTypingSettled(async (typingSettled) => {
      vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
      vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue({ offers: [], sources: [], fetchedAt: 'x' })
      vi.mocked(ordersApi.checkZones).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue([
        { zone: 'nowrinkles.dev', nameservers: ['a.ns.cloudflare.com'], provider: 'cloudflare', label: 'Cloudflare DNS', credentials: true },
      ])
      wrap(<HostKoala />)
      await typingSettled(() => {
        fireEvent.change(document.getElementById('host-koala-domain')!, { target: { value: 'nowrinkles.dev' } })
      })
      await saysItCouldNotRead('domains\' DNS', 'Request failed with status code 502', () => screen.findByTestId('zone-nowrinkles.dev'))
    })
  })

  it('asks who serves both domains\' DNS once the operator stops typing, and shows each zone\'s provider', async () => {
    await withTypingSettled(async (typingSettled) => {
      vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
      vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue({ offers: [], sources: [], fetchedAt: 'x' })
      vi.mocked(ordersApi.checkZones).mockResolvedValue([
        { zone: 'nowrinkles.dev', nameservers: ['a.ns.cloudflare.com'], provider: 'cloudflare', label: 'Cloudflare DNS', credentials: true },
        { zone: 'nowrinkles.app', nameservers: ['a.ns.porkbun.com'], provider: 'porkbun', label: 'Porkbun DNS', credentials: false, setup: 'Turn on API Access.' },
      ])
      wrap(<HostKoala />)
      await typingSettled(() => {
        fireEvent.change(document.getElementById('host-koala-domain')!, { target: { value: 'NoWrinkles.dev ' } })
        fireEvent.change(document.getElementById('host-koala-ingress')!, { target: { value: 'nowrinkles.app' } })
      })
      expect((await screen.findByTestId('zone-nowrinkles.app')).textContent).toContain('Porkbun DNS, no credentials stored. Turn on API Access.')
      expect(screen.getByTestId('zone-nowrinkles.dev').textContent).toContain('Cloudflare DNS, credentials stored')
      expect(ordersApi.checkZones).toHaveBeenCalledTimes(1)
      expect(ordersApi.checkZones).toHaveBeenCalledWith(['nowrinkles.dev', 'nowrinkles.app'])
    })
  })

  it('offers every sign-in provider the backend describes, with root\'s redirect URI, and sends those given with the quote', async () => {
    await withTypingSettled(async (typingSettled) => {
      vi.mocked(ordersApi.listServerOrders).mockResolvedValue([])
      vi.mocked(vpsApi.getVpsCatalog).mockResolvedValue(sydneyOnly)
      vi.mocked(ordersApi.quoteServer).mockResolvedValue(order)
      wrap(<HostKoala />)
      await screen.findByRole('option', { name: /VPS-2 2027/ })
      expect(await screen.findByTestId('sign-in-sso')).toBeTruthy()
      expect(screen.getByText('A provider added later')).toBeTruthy()
      await typingSettled(fillTheOrder)
      expect((await screen.findByTestId('redirect-google')).textContent).toBe('https://app.nowrinkles.dev/api/auth/provider/google/callback')
      fireEvent.change(document.getElementById('host-koala-sign-in-google-clientId')!, { target: { value: 'google-id' } })
      fireEvent.change(document.getElementById('host-koala-sign-in-google-clientSecret')!, { target: { value: 'google-fake-secret' } })
      expect((document.getElementById('host-koala-sign-in-google-clientSecret') as HTMLInputElement).type).toBe('password')
      fireEvent.click(screen.getByRole('button', { name: 'Price it' }))
      await waitFor(() => expect(ordersApi.quoteServer).toHaveBeenCalledWith(expect.objectContaining({ signIn: [{ id: 'google', values: { clientId: 'google-id', clientSecret: 'google-fake-secret' } }] })))
    })
  })
})

describe('the sign-in providers for root', () => {
  it('shows each provider\'s fields, where it is made and how, and tells each typed value by provider and field', () => {
    const typed: string[] = []
    wrap(<SignInChoices providers={signInProviders('nowrinkles.dev')} values={{ sso: { issuer: 'https://login.example.com' } }} onValue={(id, key, value) => typed.push(`${id}.${key}=${value}`)} />)
    expect(screen.getByRole('link', { name: /console.cloud.google.com/ }).getAttribute('href')).toBe('https://console.cloud.google.com/apis/credentials')
    expect(screen.getByText('Register a client at your provider.')).toBeTruthy()
    expect(screen.getByText('type root\'s domain above to see it')).toBeTruthy()
    expect((document.getElementById('host-koala-sign-in-sso-issuer') as HTMLInputElement).value).toBe('https://login.example.com')
    fireEvent.change(document.getElementById('host-koala-sign-in-sso-clientId')!, { target: { value: 'koala' } })
    expect(typed).toEqual(['sso.clientId=koala'])
  })

  it('says on the price card who people sign in with', () => {
    wrap(<QuoteCard order={{ ...order, signIn: [{ id: 'google', label: 'Google' }] }} onBought={vi.fn()} />)
    expect(screen.getByTestId('quote-sign-in').textContent).toBe('People sign in to root with Google or a password.')
  })
})

describe('who serves each domain\'s DNS', () => {
  const providers = [{ name: 'cloudflare', label: 'Cloudflare DNS' }, { name: 'porkbun', label: 'Porkbun DNS' }]

  it('says the provider its nameservers name and whether its credentials are stored, and lets the operator choose another', () => {
    const chosen: string[] = []
    wrap(<ZoneLine zone={{ zone: 'nowrinkles.app', nameservers: ['a.ns.porkbun.com'], provider: 'porkbun', label: 'Porkbun DNS', credentials: false, setup: 'Turn on API Access.' }} override="" onOverride={(provider) => chosen.push(provider)} providers={providers} />)
    expect(screen.getByText('Porkbun DNS, no credentials stored. Turn on API Access.')).toBeDefined()
    fireEvent.change(screen.getByLabelText('DNS provider for nowrinkles.app'), { target: { value: 'cloudflare' } })
    expect(chosen).toEqual(['cloudflare'])
  })

  it('says why when no provider Koala knows serves the zone', () => {
    wrap(<ZoneLine zone={{ zone: 'elsewhere.test', nameservers: ['ns1.example.net'], problem: 'elsewhere.test: its nameservers (ns1.example.net) are not Cloudflare DNS or Porkbun DNS', credentials: false }} override="" onOverride={() => undefined} providers={providers} />)
    expect(screen.getByText(/ns1\.example\.net/)).toBeDefined()
    expect(screen.getByText('Koala needs to know who serves this zone\'s DNS.')).toBeDefined()
  })
})
