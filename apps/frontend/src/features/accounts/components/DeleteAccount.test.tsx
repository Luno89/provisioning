import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DeleteAccount } from './DeleteAccount'
import * as accountApi from '../api'
import * as authApi from '../../platform/api'
import { useShellStore } from '../../platform/stores/shell'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof accountApi>()),
  getRemovalPreview: vi.fn(),
  removeMyAccount: vi.fn(),
  getApiClientsRevoked: vi.fn(async () => ({ revokedApiClients: 2 })),
}))

vi.mock('../../platform/api', async (importOriginal) => ({
  ...(await importOriginal<typeof authApi>()),
  accountRemovalPlace: vi.fn(),
}))

const renderSection = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><DeleteAccount /></QueryClientProvider>)
}

describe('deleting your own account', () => {
  it('says how many API clients removing it revokes', async () => {
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', confirmWith: 'password', permissions: { 'manage-own-account': true } } as never)
    vi.mocked(accountApi.getRemovalPreview).mockResolvedValue({ email: 'bo@example.com', blockers: [] })
    renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }))
    expect(await screen.findByText('This revokes 2 API clients.')).toBeInTheDocument()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', confirmWith: 'password', permissions: { 'manage-own-account': true } } as never)
  })

  it('removes the account only once the email and the password are typed, shows how it goes, then signs out', async () => {
    vi.mocked(accountApi.getRemovalPreview).mockResolvedValue({ email: 'bo@example.com', blockers: [] })
    vi.mocked(accountApi.removeMyAccount).mockResolvedValue({ state: { state: 'running', done: [] }, progress: 'progress-of-bo' })
    const progress = vi.spyOn(accountApi, 'getMyRemovalProgress').mockResolvedValue({ removal: { startedAt: 'then', requestedBy: 'bo', state: { state: 'running', done: [] }, steps: ['instance', 'koala'] }, progress: 'renewed' })
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }))
    const confirm = await screen.findByRole('textbox')
    const remove = screen.getByRole('button', { name: 'Delete my account' })
    fireEvent.change(confirm, { target: { value: 'bo' } })
    expect(remove).toBeDisabled()

    fireEvent.change(confirm, { target: { value: 'BO@example.com' } })
    expect(remove).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'my-own-password' } })
    fireEvent.click(remove)
    expect(await screen.findByText('removing its instance (1 of 2)')).toBeInTheDocument()
    expect(progress).toHaveBeenCalledWith('progress-of-bo')
    expect(accountApi.removeMyAccount).toHaveBeenCalledWith('BO@example.com', { password: 'my-own-password' })
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(useShellStore.getState().user).toBeNull())
  })

  it('says plainly that the projects in Deleted projects go for good with it', async () => {
    vi.mocked(accountApi.getRemovalPreview).mockResolvedValue({ email: 'bo@example.com', blockers: [], deletedProjects: 2 })
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }))
    expect(await screen.findByText('This also deletes for good the 2 projects in Deleted projects.')).toBeInTheDocument()
  })

  it('says it could not read what removing the account takes rather than showing nothing, and asks to confirm once Try again reads it', async () => {
    vi.mocked(accountApi.getRemovalPreview).mockRejectedValueOnce(new Error('Request failed with status code 500')).mockResolvedValue({ email: 'bo@example.com', blockers: [] })
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }))
    await saysItCouldNotRead('removal of your account', 'Request failed with status code 500', () => screen.findByRole('textbox'))
  })

  it('says it could not count the API clients removing it revokes, and counts them once Try again reads them', async () => {
    vi.mocked(accountApi.getRemovalPreview).mockResolvedValue({ email: 'bo@example.com', blockers: [] })
    vi.mocked(accountApi.getApiClientsRevoked).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ revokedApiClients: 2 })
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }))
    await saysItCouldNotRead('count of the API clients this revokes', 'Request failed with status code 502', () => screen.findByText('This revokes 2 API clients.'))
  })

  it('shows what still stands in the way instead of the confirmation', async () => {
    vi.mocked(accountApi.getRemovalPreview).mockResolvedValue({ email: 'bo@example.com', blockers: ['the app "odoo" is still deployed; remove it first'] })
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }))
    expect(await screen.findByText('the app "odoo" is still deployed; remove it first')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete my account' })).toBeNull()
  })
})

describe('deleting an account with two-factor sign-in on', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', confirmWith: 'two-factor', permissions: { 'manage-own-account': true } } as never)
  })

  it('asks for a code it sends on request, never the password', async () => {
    vi.mocked(accountApi.getRemovalPreview).mockResolvedValue({ email: 'bo@example.com', blockers: [] })
    vi.mocked(accountApi.removeMyAccount).mockResolvedValue({ state: { state: 'running', done: [] }, progress: 'progress-of-bo' })
    const sent = vi.spyOn(accountApi, 'sendConfirmCode').mockResolvedValue(undefined)
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }))
    const [confirm, code] = await screen.findAllByRole('textbox')
    expect(screen.queryByLabelText('Your password')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send me a code' }))
    await waitFor(() => expect(sent).toHaveBeenCalled())
    fireEvent.change(confirm!, { target: { value: 'bo@example.com' } })
    fireEvent.change(code!, { target: { value: '12a3456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }))
    await waitFor(() => expect(accountApi.removeMyAccount).toHaveBeenCalledWith('bo@example.com', { code: '123456' }))
  })
})

describe('deleting your account from inside an instance', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShellStore.getState().setUser({ id: 'bo', email: 'bo@example.com', permissions: { 'manage-own-account': false } } as never)
  })

  it('removes nothing here and sends you to Koala, where the account is kept', async () => {
    vi.mocked(authApi.accountRemovalPlace).mockResolvedValue('https://koala.dev/#/remove-account')
    renderSection()

    const link = await screen.findByRole('link', { name: 'Delete my account on Koala…' })
    expect(link).toHaveAttribute('href', 'https://koala.dev/#/remove-account')
    expect(screen.queryByRole('button', { name: 'Delete account…' })).toBeNull()
    expect(accountApi.getRemovalPreview).not.toHaveBeenCalled()
  })

  it('says why it cannot send you to Koala when the instance does not answer, and sends you once Try again reads where', async () => {
    vi.mocked(authApi.accountRemovalPlace).mockRejectedValueOnce(Object.assign(new Error('Network Error'), { isAxiosError: true })).mockResolvedValue('https://koala.dev/#/remove-account')
    renderSection()

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Delete my account on Koala…' })).toBeNull()
    await saysItCouldNotRead('place to delete your account', 'Network Error', () => screen.findByRole('link', { name: 'Delete my account on Koala…' }))
  })
})

