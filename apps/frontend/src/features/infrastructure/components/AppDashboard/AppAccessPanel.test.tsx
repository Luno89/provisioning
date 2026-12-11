import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppAccessPanel } from './AppAccessPanel'
import type { Deployment } from '../../types/deployment'
import { refused } from '../../../../test/refused'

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
  return render(
    <QueryClientProvider client={client}>
      <AppAccessPanel deployment={dep} />
    </QueryClientProvider>,
  )
}

const baseDep: Deployment = {
  id: 'dep-odoo',
  name: 'erp',
  appType: 'odoo-project',
  clusterId: 'c1',
  status: 'running',
  isExposedPublicly: true,
  publicAccess: 'private',
  publicExposureUrl: 'https://erp-desk.example.com',
}

describe('AppAccessPanel', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  beforeEach(() => {
    vi.clearAllMocks()
    getMock.mockResolvedValue({
      data: {
        supported: true,
        issuer: 'https://root.example.com/oidc',
        tokenEndpoint: 'https://root.example.com/oidc/token',
        resource: 'urn:koala:app:inst-1:dep-odoo',
        sso: {
          mode: 'oidc',
          label: 'Single sign-on via Koala (OIDC)',
          description: 'Signs you in automatically through Koala root using OpenID Connect (PKCE + RS256).',
          automatic: true,
        },
        clients: [
          {
            clientId: 'c-existing',
            deploymentId: 'dep-odoo',
            kind: 'app-api',
            name: 'Existing Bot',
            resource: 'urn:koala:app:inst-1:dep-odoo',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    })
    putMock.mockResolvedValue({ data: { ...baseDep, publicAccess: 'public' } })
    postMock.mockResolvedValue({
      data: {
        clientId: 'c-created',
        clientSecret: 'super-one-time-secret',
        deploymentId: 'dep-odoo',
        kind: 'app-api',
        name: 'CI Webhook',
        resource: 'urn:koala:app:inst-1:dep-odoo',
        issuer: 'https://root.example.com/oidc',
        tokenEndpoint: 'https://root.example.com/oidc/token',
        createdAt: '2026-01-01T00:00:00Z',
      },
    })
    deleteMock.mockResolvedValue({ data: { revoked: true } })
  })

  it('shows private-by-default access, SSO details, and toggles to public', async () => {
    renderPanel(baseDep)

    expect(screen.getByText(/Private — Koala sign-in required/i)).toBeTruthy()
    await waitFor(() => expect(screen.getByText('Single sign-on via Koala (OIDC)')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /Public/i }))
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/deployments/dep-odoo/public-access', { access: 'public' })
    })
  })

  it('creates an API OAuth client showing the one-time secret and revokes existing clients', async () => {
    renderPanel(baseDep)

    await waitFor(() => expect(screen.getByText('Existing Bot')).toBeTruthy())

    const input = screen.getByPlaceholderText(/Client name/i)
    fireEvent.change(input, { target: { value: 'CI Webhook' } })
    fireEvent.click(screen.getByRole('button', { name: /Create Client/i }))

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/deployments/dep-odoo/oauth-clients', { name: 'CI Webhook' })
      expect(screen.getByText('super-one-time-secret')).toBeTruthy()
      expect(screen.getByText(/grant_type=client_credentials/)).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /Revoke/i }))
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/deployments/dep-odoo/oauth-clients/c-existing')
    })
  })

  it('shows warning banner and hides API OAuth client manager when public', async () => {
    renderPanel({ ...baseDep, publicAccess: 'public' })
    expect(screen.getByText(/Anyone on the internet can reach this URL/i)).toBeTruthy()
    expect(screen.queryByText(/API OAuth Clients/i)).toBeNull()
  })

  it('shows sign-in applied or failed status on exposed apps', async () => {
    renderPanel({ ...baseDep, signInStatus: 'applied' })
    await waitFor(() => expect(screen.getByText('Sign-in applied.')).toBeTruthy())
    renderPanel({ ...baseDep, isExposedPublicly: false, isExposedLocally: true, localExposureUrl: 'http://erp.localhost:8080', signInStatus: 'failed', signInReason: 'pod not ready' })
    await waitFor(() => expect(screen.getByText(/Sign-in setup failed: pod not ready/)).toBeTruthy())
  })

  it('says sign-in waits, and why, when it cannot be set up yet', async () => {
    renderPanel({ ...baseDep, signInStatus: 'waiting', signInReason: 'sign-in through Koala is set up once the project has an address' })
    await waitFor(() => expect(screen.getByText('Sign-in waits: sign-in through Koala is set up once the project has an address')).toBeTruthy())
  })

  it('makes a public app private again', async () => {
    renderPanel({ ...baseDep, publicAccess: 'public' })
    fireEvent.click(screen.getByRole('button', { name: /Private/i }))
    await waitFor(() => expect(putMock).toHaveBeenCalledWith('/deployments/dep-odoo/public-access', { access: 'private' }))
  })

  it('says why who reaches the app could not be changed, in the server\'s words', async () => {
    putMock.mockRejectedValueOnce(refused(409, { error: 'the app is still being deployed' }))
    renderPanel(baseDep)
    fireEvent.click(screen.getByRole('button', { name: /Public/i }))
    expect(await screen.findByText('Could not change who reaches this app: the app is still being deployed')).toBeTruthy()
  })

  it('says why an OAuth client could not be created, in the server\'s words', async () => {
    postMock.mockRejectedValueOnce(refused(400, { error: 'a client of that name exists' }))
    renderPanel(baseDep)
    fireEvent.change(await screen.findByPlaceholderText(/Client name/i), { target: { value: 'CI Webhook' } })
    fireEvent.click(screen.getByRole('button', { name: /Create Client/i }))
    expect(await screen.findByText('Could not create the OAuth client: a client of that name exists')).toBeTruthy()
    expect(screen.queryByText(/Save this client secret now/)).toBeNull()
  })

  it('says why an OAuth client could not be revoked, in the server\'s words, and keeps it listed', async () => {
    deleteMock.mockRejectedValueOnce(refused(503, { error: 'root cannot be reached' }))
    renderPanel(baseDep)
    fireEvent.click(await screen.findByRole('button', { name: /Revoke/i }))
    expect(await screen.findByText('Could not revoke the OAuth client: root cannot be reached')).toBeTruthy()
    expect(screen.getByText('Existing Bot')).toBeTruthy()
  })

  const created = async () => {
    renderPanel(baseDep)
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
