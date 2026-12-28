import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppAccessPanel } from './AppAccessPanel'
import type { Deployment } from '../../types/deployment'
import { refused } from '../../../../test/refused'
import { saysItCouldNotRead } from '../../../../test/read-failed'

const getMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const postMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const putMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const deleteMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

vi.mock('../../../../api/client', async (original) => ({
  ...(await original<typeof import('../../../../api/client')>()),
  api: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
    put: (...args: unknown[]) => putMock(...args),
    delete: (...args: unknown[]) => deleteMock(...args),
  },
}))

const renderPanel = (dep: Deployment) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <AppAccessPanel deployment={dep} />
    </QueryClientProvider>,
  )
  return { invalidate, unmount }
}

const OIDC_SSO = {
  mode: 'oidc',
  label: 'Single sign-on via Koala (OIDC)',
  description: 'Signs you in automatically through Koala root using OpenID Connect (PKCE + RS256).',
  automatic: true,
}

const EDGE_SSO = {
  mode: 'edge-only',
  label: 'Protected by Koala at the edge',
  description: 'No separate app login. Browsers use your Koala session; API callers authenticate with an OAuth Bearer token.',
  automatic: false,
}

const oauthAnswer = (sso: typeof OIDC_SSO) => ({
  data: {
    supported: true,
    issuer: 'https://root.example.com/oidc',
    tokenEndpoint: 'https://root.example.com/oidc/token',
    resource: 'urn:koala:app:inst-1:dep-1',
    sso,
    clients: [
      {
        clientId: 'c-existing',
        deploymentId: 'dep-1',
        kind: 'app-api',
        name: 'Existing Bot',
        resource: 'urn:koala:app:inst-1:dep-1',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
  },
})

const edgeDep: Deployment = {
  id: 'dep-1',
  name: 'llm',
  appType: 'vllm',
  clusterId: 'c1',
  status: 'running',
  isExposedPublicly: true,
  publicAccess: 'private',
  publicExposureUrl: 'https://llm-desk.example.com',
}

const odooDep: Deployment = { ...edgeDep, name: 'erp', appType: 'odoo', publicExposureUrl: 'https://erp-desk.example.com' }

describe('AppAccessPanel', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  beforeEach(() => {
    vi.clearAllMocks()
    getMock.mockResolvedValue(oauthAnswer(OIDC_SSO))
    putMock.mockResolvedValue({ data: { ...odooDep, publicAccess: 'public' } })
    postMock.mockResolvedValue({
      data: {
        clientId: 'c-created',
        clientSecret: 'super-one-time-secret',
        deploymentId: 'dep-1',
        kind: 'app-api',
        name: 'CI Webhook',
        resource: 'urn:koala:app:inst-1:dep-1',
        issuer: 'https://root.example.com/oidc',
        tokenEndpoint: 'https://root.example.com/oidc/token',
        createdAt: '2026-01-01T00:00:00Z',
      },
    })
    deleteMock.mockResolvedValue({ data: { revoked: true } })
  })

  it('says it could not read the app\'s sign-in and API clients rather than offering none, and shows them once Try again reads them', async () => {
    getMock.mockRejectedValueOnce(new Error('Request failed with status code 503'))
    renderPanel(odooDep)
    await saysItCouldNotRead('sign-in and API clients', 'Request failed with status code 503', () => screen.findByText('Existing Bot'))
  })

  describe('an app Koala signs you in to itself', () => {
    it('shows private-by-default access, its sign-in, and toggles to public', async () => {
      renderPanel(odooDep)
      expect(screen.getByText(/Private — Koala sign-in required/i)).toBeTruthy()
      await waitFor(() => expect(screen.getByText('Single sign-on via Koala (OIDC)')).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: /Public/i }))
      await waitFor(() => {
        expect(putMock).toHaveBeenCalledWith('/deployments/dep-1/public-access', { access: 'public' })
      })
    })

    it('offers API access for scripts apart from its sign-in, saying it signs no one in', async () => {
      renderPanel({ ...odooDep, signInStatus: 'applied' })
      await waitFor(() => expect(screen.getByText('Sign-in is set up.')).toBeTruthy())
      expect(await screen.findByText('API access for scripts')).toBeTruthy()
      expect(screen.getByText(/They do not sign people in/)).toBeTruthy()
      expect(screen.getByText('Existing Bot')).toBeTruthy()
    })

    it('says while Koala is setting sign-in up', async () => {
      renderPanel({ ...odooDep, signInStatus: 'running', signInReason: '' })
      await waitFor(() => expect(screen.getByText('Koala is setting sign-in up in this app.')).toBeTruthy())
      expect(screen.queryByRole('button', { name: 'Set it up again' })).toBeNull()
    })

    it('says why sign-in failed and sets it up again when asked, telling the app list', async () => {
      postMock.mockResolvedValueOnce({ data: { ...odooDep, signInStatus: 'running', signInReason: '' } })
      const { invalidate } = renderPanel({ ...odooDep, isExposedPublicly: false, isExposedLocally: true, localExposureUrl: 'http://erp.localhost:8080', signInStatus: 'failed', signInReason: 'Name or service not known' })
      await waitFor(() => expect(screen.getByText('Sign-in setup failed: Name or service not known')).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: 'Set it up again' }))
      await waitFor(() => expect(postMock).toHaveBeenCalledWith('/deployments/dep-1/sign-in/again'))
      await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['deployments', 'list'] }))
    })

    it('says whose account could not be brought up to date in the app and why, apart from its set-up, and offers to set sign-in up again', async () => {
      const undone = 'cy@example.com\'s account could not be disabled in erp: Koala holds no key to erp\'s API yet'
      renderPanel({ ...odooDep, signInStatus: 'failed', signInReason: undone, accountsUndone: undone })
      await waitFor(() => expect(screen.getByText(`People's accounts in this app are not up to date: ${undone}`)).toBeTruthy())
      expect(screen.queryByText(/Sign-in setup failed/)).toBeNull()
      expect(screen.getAllByRole('button', { name: 'Set it up again' })).toHaveLength(1)
    })

    it('says both when the set-up failed too, and says the accounts beside a set-up that is running', async () => {
      const both = renderPanel({ ...odooDep, signInStatus: 'failed', signInReason: 'Name or service not known', accountsUndone: 'its machine is off' })
      await waitFor(() => expect(screen.getByText('Sign-in setup failed: Name or service not known')).toBeTruthy())
      expect(screen.getByText('People\'s accounts in this app are not up to date: its machine is off')).toBeTruthy()
      expect(screen.getAllByRole('button', { name: 'Set it up again' })).toHaveLength(1)
      both.unmount()
      renderPanel({ ...odooDep, signInStatus: 'running', signInReason: '', accountsUndone: 'its machine is off' })
      await waitFor(() => expect(screen.getByText('People\'s accounts in this app are not up to date: its machine is off')).toBeTruthy())
      expect(screen.queryByRole('button', { name: 'Set it up again' })).toBeNull()
    })

    it('says why sign-in could not be set up again, in the server\'s words', async () => {
      postMock.mockRejectedValueOnce(refused(503, { error: 'this Koala holds no client of root, so it cannot sign anyone in to an app' }))
      renderPanel({ ...odooDep, signInStatus: 'failed', signInReason: 'Name or service not known' })
      fireEvent.click(await screen.findByRole('button', { name: 'Set it up again' }))
      expect(await screen.findByText('Could not set sign-in up again: this Koala holds no client of root, so it cannot sign anyone in to an app')).toBeTruthy()
    })

    it('says sign-in waits, and why, when it cannot be set up yet', async () => {
      renderPanel({ ...odooDep, signInStatus: 'waiting', signInReason: 'sign-in through Koala is set up once the project has an address' })
      await waitFor(() => expect(screen.getByText('Sign-in waits: sign-in through Koala is set up once the project has an address')).toBeTruthy())
    })
  })

  it('offers the same API access on an app Koala does not sign you in to itself, with no sign-in to set up again', async () => {
    getMock.mockResolvedValue(oauthAnswer(EDGE_SSO))
    renderPanel({ ...edgeDep, signInStatus: 'failed', signInReason: 'never set up' })
    await waitFor(() => expect(screen.getByText('Protected by Koala at the edge')).toBeTruthy())
    expect(await screen.findByText('API access for scripts')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set it up again' })).toBeNull()
  })

  it('creates an API OAuth client showing the one-time secret and revokes existing clients', async () => {
    renderPanel(odooDep)

    await waitFor(() => expect(screen.getByText('Existing Bot')).toBeTruthy())

    const input = screen.getByPlaceholderText(/Client name/i)
    fireEvent.change(input, { target: { value: 'CI Webhook' } })
    fireEvent.click(screen.getByRole('button', { name: /Create Client/i }))

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/deployments/dep-1/oauth-clients', { name: 'CI Webhook' })
      expect(screen.getByText('super-one-time-secret')).toBeTruthy()
      expect(screen.getByText(/grant_type=client_credentials/)).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /Revoke/i }))
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/deployments/dep-1/oauth-clients/c-existing')
    })
  })

  it('shows warning banner and hides API OAuth client manager when public', async () => {
    renderPanel({ ...odooDep, publicAccess: 'public' })
    expect(screen.getByText(/Anyone on the internet can reach this URL/i)).toBeTruthy()
    expect(screen.queryByText('API access for scripts')).toBeNull()
  })

  it('makes a public app private again', async () => {
    renderPanel({ ...odooDep, publicAccess: 'public' })
    fireEvent.click(screen.getByRole('button', { name: /Private/i }))
    await waitFor(() => expect(putMock).toHaveBeenCalledWith('/deployments/dep-1/public-access', { access: 'private' }))
  })

  it('says why who reaches the app could not be changed, in the server\'s words', async () => {
    putMock.mockRejectedValueOnce(refused(409, { error: 'the app is still being deployed' }))
    renderPanel(odooDep)
    fireEvent.click(screen.getByRole('button', { name: /Public/i }))
    expect(await screen.findByText('Could not change who reaches this app: the app is still being deployed')).toBeTruthy()
  })

  it('says why an OAuth client could not be created, in the server\'s words', async () => {
    postMock.mockRejectedValueOnce(refused(400, { error: 'a client of that name exists' }))
    renderPanel(odooDep)
    fireEvent.change(await screen.findByPlaceholderText(/Client name/i), { target: { value: 'CI Webhook' } })
    fireEvent.click(screen.getByRole('button', { name: /Create Client/i }))
    expect(await screen.findByText('Could not create the OAuth client: a client of that name exists')).toBeTruthy()
    expect(screen.queryByText(/Save this client secret now/)).toBeNull()
  })

  it('says why an OAuth client could not be revoked, in the server\'s words, and keeps it listed', async () => {
    deleteMock.mockRejectedValueOnce(refused(503, { error: 'root cannot be reached' }))
    renderPanel(odooDep)
    fireEvent.click(await screen.findByRole('button', { name: /Revoke/i }))
    expect(await screen.findByText('Could not revoke the OAuth client: root cannot be reached')).toBeTruthy()
    expect(screen.getByText('Existing Bot')).toBeTruthy()
  })

  const created = async () => {
    renderPanel(odooDep)
    fireEvent.change(await screen.findByPlaceholderText(/Client name/i), { target: { value: 'CI Webhook' } })
    fireEvent.click(screen.getByRole('button', { name: /Create Client/i }))
    await screen.findByText('super-one-time-secret')
  }

  it('copies the new client\'s ID and secret, saying so only once the clipboard took them', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    await created()
    fireEvent.click(screen.getByRole('button', { name: 'Copy client secret' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy client secret' }).getAttribute('title')).toBe('Copied'))
    expect(screen.getByRole('button', { name: 'Copy client ID' }).getAttribute('title')).toBe('Copy')
    fireEvent.click(screen.getByRole('button', { name: 'Copy client ID' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy client ID' }).getAttribute('title')).toBe('Copied'))
    expect(writeText.mock.calls).toEqual([['super-one-time-secret'], ['c-created']])
  })

  it('says the secret was not copied when the browser refuses the clipboard', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async () => { throw new Error('Document is not focused') } } })
    await created()
    fireEvent.click(screen.getByRole('button', { name: 'Copy client secret' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy client secret' }).getAttribute('title')).toBe('Could not copy'))
  })

  it('hides the one-time secret once dismissed', async () => {
    await created()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('super-one-time-secret')).toBeNull()
  })
})
