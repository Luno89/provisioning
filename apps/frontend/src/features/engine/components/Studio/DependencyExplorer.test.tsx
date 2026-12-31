import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DependencyExplorer from './DependencyExplorer'
import { api } from '../../../../api/client'
import type { DependencyView } from '../../api/workspaceDependencies'
import { answeringApi } from '../../../../test/answering-api'
import { Queried } from '../../../../test/queried'
import { refused } from '../../../../test/refused'

const params = vi.hoisted(() => ({ name: undefined as string | undefined }))
const went = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async () => (await import('../../../../test/explorer-router')).explorerRouter(params, went))
vi.mock('../../../../api/client', async (orig) => (await import('../../../../test/mocked-api')).mockedApi(orig, 'get', 'put', 'delete'))
vi.mock('./shared', async (orig) => {
  const read = (data: unknown) => () => ({ data, isPending: false, isError: false, error: null })
  return { ...(await orig<typeof import('./shared')>()), useEngineTools: read([]), useAgents: read([]), useMcpCatalogue: read({ servers: [], templates: [] }) }
})
vi.mock('../../../checks/shared', async (orig) => ({
  ...(await orig<typeof import('../../../checks/shared')>()),
  useScenarios: () => ({ data: [] }),
  useLevel2Runs: () => ({ data: [] }),
}))

const poppler: DependencyView = {
  name: 'poppler', summary: 'Reads PDFs.', provides: ['pdftotext'], install: [{ via: 'dnf', packages: ['poppler-utils'] }], mine: true, script: false,
  usedBy: { tools: [], servers: [], dependencies: [], steps: [], trees: [] },
}

const verbs = answeringApi(api, { dependencies: [poppler] })

const open = () => render(<Queried><DependencyExplorer /></Queried>)

beforeEach(() => { params.name = undefined })

describe('a workspace dependency of your own', () => {
  it('is named, filled in and saved, then opened', async () => {
    verbs.put.mockResolvedValue({ data: { dependency: { ...poppler, name: 'ripgrep' } } })
    open()
    await userEvent.click(screen.getByRole('button', { name: 'New tool' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Name of the new tool' }), 'ripgrep{Enter}')
    await userEvent.type(screen.getByLabelText('Summary'), 'Searches text.')
    await userEvent.type(screen.getByLabelText('Programs'), 'rg')
    await userEvent.type(screen.getByLabelText('Install: dnf packages'), 'ripgrep')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(went).toHaveBeenCalledWith({ to: '/agents/dependencies/$name', params: { name: 'ripgrep' } }))
    expect(verbs.put).toHaveBeenCalledWith('/workspace-dependencies/ripgrep', { name: 'ripgrep', summary: 'Searches text.', provides: ['rg'], install: [{ via: 'dnf', packages: ['ripgrep'] }] })
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  })

  it('says every reason it was not saved, and keeps what was written', async () => {
    params.name = 'poppler'
    verbs.put.mockRejectedValueOnce(refused(400, { error: 'It cannot be saved.', problems: ['nothing installs it', 'it provides nothing'] }))
    open()
    const summary = await screen.findByLabelText('Summary')
    await userEvent.type(summary, ' And more.')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    const said = await screen.findByRole('alert')
    expect(said).toHaveTextContent('nothing installs it')
    expect(said).toHaveTextContent('it provides nothing')
    expect(summary).toHaveValue('Reads PDFs. And more.')
    expect(went).not.toHaveBeenCalled()
  })

  it('is deleted, and leads back to the others', async () => {
    params.name = 'poppler'
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(went).toHaveBeenCalledWith({ to: '/agents/dependencies' }))
    expect(verbs.delete).toHaveBeenCalledWith('/workspace-dependencies/poppler')
  })

  it('says why it could not be deleted, and stays on it', async () => {
    params.name = 'poppler'
    verbs.delete.mockRejectedValueOnce(refused(409, { error: 'read_pdf still needs it.' }))
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('read_pdf still needs it.')
    expect(went).not.toHaveBeenCalled()
  })
})
