import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AppNew } from './AppNew'
import { api } from '../../../api/client'
import type { AppDeployWizardProps } from './AppDeployWizard/index'
import { useShellStore } from '../../platform'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

let mounts = 0

vi.mock('./AppDeployWizard/index', async () => {
  const { useState } = await import('react')
  function FormStandIn(given: AppDeployWizardProps) {
    const { preset, onClose, onDeploy } = given
    const [mount] = useState(() => { mounts += 1; return mounts })
    return (
      <div>
        <p data-testid="form-of">{JSON.stringify(preset)}</p>
        <p data-testid="form-mount">{mount}</p>
        <p data-testid="form-props">{Object.keys(given).sort().join(',')}</p>
        <button type="button" onClick={onClose}>leave</button>
        <button type="button" onClick={() => onDeploy({ name: 'x' } as never)}>deploy</button>
      </div>
    )
  }
  return { default: FormStandIn }
})

const get = vi.mocked(api.get)
const images = { webRepo: 'library/wordpress', webTag: 'apache', dbRepo: 'library/mariadb', dbTag: 'latest' }

const setup = (appType: string) => {
  const handlers = { onBack: vi.fn(), onDeploy: vi.fn() }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = (type: string) => (
    <QueryClientProvider client={qc}>
      <AppNew appType={type} clusters={[]} deployments={[]} {...handlers} />
    </QueryClientProvider>
  )
  const shown = render(page(appType))
  return { ...handlers, user: userEvent.setup(), at: (type: string) => shown.rerender(page(type)), leave: () => shown.unmount() }
}

const formOf = async () => JSON.parse((await screen.findByTestId('form-of')).textContent ?? '') as Record<string, unknown>

beforeEach(() => {
  vi.resetAllMocks()
  mounts = 0
  useShellStore.setState({ appDeploy: null })
  get.mockResolvedValue({ data: [
    { id: 'wordpress', uiDefaults: { native: images, hasDatabase: true, strategies: ['native'] } },
    { id: 'odoo', uiDefaults: { native: { ...images, webRepo: 'library/odoo' }, hasDatabase: true, strategies: ['native'] } },
    { id: 'gitea', label: 'Gitea', deploysFromSpec: true },
  ] })
})

describe('the form of the app chosen from the catalogue', () => {
  it('waits for the catalogue, then starts from what choosing that app sets', async () => {
    setup('wordpress')
    expect(screen.getByRole('status')).toHaveTextContent('Reading the catalogue…')
    expect(await formOf()).toMatchObject({ appType: 'wordpress', name: 'Wordpress-Production', strategy: 'native', odooRepo: 'library/wordpress', pgRepo: 'library/mariadb' })
  })

  it('opens for an app the person\'s own catalogue offers', async () => {
    setup('gitea')
    expect(await formOf()).toMatchObject({ appType: 'gitea', name: 'Gitea-Production' })
  })

  it('starts from what another page prepared for that app, and forgets it on leaving', async () => {
    useShellStore.setState({ appDeploy: { appType: 'wordpress', name: 'shop', clusterId: 'c9' } })
    const { leave } = setup('wordpress')
    expect(await formOf()).toEqual({ appType: 'wordpress', name: 'shop', clusterId: 'c9' })
    leave()
    expect(useShellStore.getState().appDeploy).toBeNull()
  })

  it('does not start another app\'s form from it', async () => {
    useShellStore.setState({ appDeploy: { appType: 'vllm', name: 'qwen' } })
    setup('wordpress')
    expect(await formOf()).toMatchObject({ appType: 'wordpress', name: 'Wordpress-Production' })
  })

  it('says so at an address that names no app Koala can add, and goes back to the catalogue', async () => {
    const { onBack, user } = setup('nonesuch')
    expect(await screen.findByRole('heading', { level: 1, name: 'No such app' })).toBeInTheDocument()
    expect(screen.getByText('Koala has no app called nonesuch to add.')).toBeInTheDocument()
    expect(screen.queryByTestId('form-of')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Back to Choose an app' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('says the catalogue could not be read, and shows no form made without it', async () => {
    get.mockRejectedValue(new Error('Request failed with status code 502'))
    setup('wordpress')
    expect(await screen.findByRole('alert')).toHaveTextContent('app catalogue')
    expect(screen.queryByTestId('form-of')).toBeNull()
  })

  it('hands the form\'s deploy and its way back to the page', async () => {
    const { onBack, onDeploy, user } = setup('wordpress')
    await formOf()
    await user.click(screen.getByRole('button', { name: 'deploy' }))
    expect(onDeploy).toHaveBeenCalledWith({ name: 'x' })
    await user.click(screen.getByRole('button', { name: 'leave' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('starts the form over when the address names another app, and only then', async () => {
    const { at } = setup('wordpress')
    await formOf()
    expect(screen.getByTestId('form-mount')).toHaveTextContent('1')
    at('wordpress')
    expect(screen.getByTestId('form-mount')).toHaveTextContent('1')
    at('odoo')
    expect(screen.getByTestId('form-mount')).toHaveTextContent('2')
    expect(await formOf()).toMatchObject({ appType: 'odoo', name: 'Odoo-Production', odooRepo: 'library/odoo' })
  })

  it('gives the form no way to change which app it sets up', async () => {
    setup('wordpress')
    await formOf()
    expect(screen.getByTestId('form-props')).toHaveTextContent('clusters,deployments,onClose,onDeploy,preset')
  })
})
