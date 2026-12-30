import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { JoinProject } from './JoinProject'
import * as accountsApi from '../api'
import { INSTANCE_GO_URL } from '../../instances'
import { pendingJoin, forgetJoin } from '../lib/pending-join'

vi.mock('../api', async (orig) => ({
  ...(await orig<typeof accountsApi>()),
  getInvitation: vi.fn(),
  joinProject: vi.fn(),
}))

const ANN_INVITES_BO = { projectName: 'Shop', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' as const }
const BO = { id: 'bo', email: 'bo@example.com' }

type Viewer = { id: string; email: string } | null

const joinAs = (code: string, user: Viewer, onSignIn: () => void, onSignOut: () => void) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {user === null ? <JoinProject code={code} user={null} onSignIn={onSignIn} /> : <JoinProject code={code} user={user} onSignOut={onSignOut} />}
  </QueryClientProvider>
)

const renderJoin = ({ user = null }: { user?: Viewer } = {}) => {
  const onSignIn = vi.fn()
  const onSignOut = vi.fn()
  render(joinAs('abc', user, onSignIn, onSignOut))
  return { onSignIn, onSignOut }
}

describe('joining a project at root, from the emailed link', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    forgetJoin()
  })

  it('lets the invited address join after making its account with the invite, which spent it, and opens the project', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue({ ...ANN_INVITES_BO, state: 'used' })
    vi.mocked(accountsApi.joinProject).mockResolvedValue({ instanceId: 'inst-ann', projectId: 'p1', projectName: 'Shop' })
    renderJoin({ user: BO })
    fireEvent.click(await screen.findByRole('button', { name: 'Join' }))
    expect((await screen.findByRole('link', { name: 'Open Shop' })).getAttribute('href')).toBe(`${INSTANCE_GO_URL}?project=p1`)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('tells whoever may join, signed in or not, that the one who invited them will see their sign-ins', async () => {
    const said = 'ann@example.com will see when, and from which device and address, you sign in to their Koala. Each sign-in stays visible to them for a year, also after you leave.'
    vi.mocked(accountsApi.getInvitation).mockResolvedValue(ANN_INVITES_BO)
    renderJoin()
    expect(await screen.findByText(said)).toBeInTheDocument()
    cleanup()
    renderJoin({ user: BO })
    expect(await screen.findByText(said)).toBeInTheDocument()
    cleanup()
    vi.mocked(accountsApi.getInvitation).mockResolvedValue({ ...ANN_INVITES_BO, state: 'expired' })
    renderJoin()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(said)).toBeNull()
  })

  it('names the project and who invited them, and to someone signed out offers to sign in or make their account, keeping the invite for after', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue(ANN_INVITES_BO)
    const { onSignIn } = renderJoin()
    expect(await screen.findByRole('heading', { level: 1, name: 'Join Shop' })).toBeDefined()
    expect(screen.getByRole('img', { name: /^Koala/ })).toBeInTheDocument()
    expect(screen.getByText('ann@example.com invited bo@example.com to work on it with them.')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Sign in or make your account' }).className).toContain('bg-[var(--leaf-stem)]')
    fireEvent.click(screen.getByRole('button', { name: 'Sign in or make your account' }))
    expect(onSignIn).toHaveBeenCalled()
    expect(pendingJoin()).toEqual({ code: 'abc', email: 'bo@example.com' })
  })

  it('joins someone signed in as the invited address, then opens the project on its owner\'s Koala', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue(ANN_INVITES_BO)
    vi.mocked(accountsApi.joinProject).mockResolvedValue({ instanceId: 'inst-ann', projectId: 'p1', projectName: 'Shop' })
    renderJoin({ user: BO })
    fireEvent.click(await screen.findByRole('button', { name: 'Join' }))
    const open = await screen.findByRole('link', { name: 'Open Shop' })
    expect(open.getAttribute('href')).toBe(`${INSTANCE_GO_URL}?project=p1`)
    expect(accountsApi.joinProject).toHaveBeenCalledWith('abc')
  })

  it('tells someone signed in as another address whom the invite is for, and offers to sign out', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue(ANN_INVITES_BO)
    const { onSignOut } = renderJoin({ user: { id: 'cy', email: 'cy@example.com' } })
    expect(await screen.findByText('This invite is for bo@example.com, and you are signed in as cy@example.com.')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Join' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(onSignOut).toHaveBeenCalled()
  })

  it('says an invite was used, expired or withdrawn, and to ask whoever sent it for a new one', async () => {
    for (const [state, said, viewer] of [
      ['used', 'This invite has already been used; ask whoever sent it for a new one. The projects you are on are on your home page.', null],
      ['used', 'This invite has already been used; ask whoever sent it for a new one. The projects you are on are on your home page.', { id: 'cy', email: 'cy@example.com' }],
      ['expired', 'This invite has expired; ask whoever sent it for a new one.', BO],
      ['withdrawn', 'This invite was withdrawn; ask whoever sent it for a new one.', BO],
    ] as const) {
      vi.mocked(accountsApi.getInvitation).mockResolvedValue({ ...ANN_INVITES_BO, state })
      const { unmount } = render(joinAs(state, viewer, vi.fn(), vi.fn()))
      expect((await screen.findByRole('alert')).textContent).toBe(said)
      unmount()
    }
  })

  it('says root\'s refusal of the join, and that there is no such invite', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue(ANN_INVITES_BO)
    vi.mocked(accountsApi.joinProject).mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 410, data: { error: 'This invite has already been used; ask whoever sent it for a new one' } } }))
    renderJoin({ user: BO })
    fireEvent.click(await screen.findByRole('button', { name: 'Join' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This invite has already been used; ask whoever sent it for a new one')
  })

  it('names an app shared on its own and who shared it, takes it, and opens the app at its address', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue({ appName: 'Books', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' })
    vi.mocked(accountsApi.joinProject).mockResolvedValue({ instanceId: 'inst-ann', app: 'dep-books', appName: 'Books', address: 'https://books.ann.example' })
    renderJoin({ user: BO })
    expect(await screen.findByText('Open Books')).toBeDefined()
    expect(screen.getByText('ann@example.com shared it with bo@example.com.')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Take it' }))
    expect((await screen.findByRole('link', { name: 'Open Books' })).getAttribute('href')).toBe('https://books.ann.example')
  })

  it('says when an app taken has no address yet', async () => {
    vi.mocked(accountsApi.getInvitation).mockResolvedValue({ appName: 'Books', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' })
    vi.mocked(accountsApi.joinProject).mockResolvedValue({ instanceId: 'inst-ann', app: 'dep-books', appName: 'Books' })
    renderJoin({ user: BO })
    fireEvent.click(await screen.findByRole('button', { name: 'Take it' }))
    expect(await screen.findByText('Books has no address yet; it opens from your home page once its owner exposes it.')).toBeDefined()
  })

  it('says there is no such invite', async () => {
    vi.mocked(accountsApi.getInvitation).mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 404, data: { error: 'There is no such invite' } } }))
    renderJoin({ user: BO })
    expect((await screen.findByRole('alert')).textContent).toBe('There is no such invite')
  })
})
