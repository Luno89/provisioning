import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ProjectFiles from './index'
import * as groveApi from '../../api/grove'
import * as projectsApi from '../../api/projects'
import * as designsApi from '../../api/designs'
import * as projectFilesApi from '../../api/project-files'
import * as filesApi from '../../../files/api/files'
import { Queried } from '../../../../test/queried'

vi.mock('../../api/grove', async (orig) => (await import('../../../../test/mocked-module')).withResolved(orig<typeof groveApi>, { listTrees: [], listBranches: [], listLeaves: [] }))
vi.mock('../../api/projects', async (orig) => (await import('../../../../test/mocked-module')).withResolved(orig<typeof projectsApi>, { listProjects: [{ id: 'p1', name: 'Shop', giteaOwner: 'o', giteaRepo: 'r', can: ['see-builds'] }] }))
vi.mock('../../api/designs', async (orig) => (await import('../../../../test/mocked-module')).withResolved(orig<typeof designsApi>, { getDesigns: [] }))
vi.mock('../../api/project-files', async (orig) => (await import('../../../../test/mocked-module')).withMocked(orig<typeof projectFilesApi>, 'listProjectFiles', 'getProjectFileContent'))
vi.mock('../../../files/api/files', async (orig) => (await import('../../../../test/mocked-module')).withMocked(orig<typeof filesApi>, 'listStoredFiles'))
vi.mock('../ProjectEditor/EditorPane.js', () => ({ EditorPane: ({ file }: { file: { content: string } }) => <pre>{file.content}</pre> }))

beforeEach(() => {
  vi.mocked(projectFilesApi.listProjectFiles).mockResolvedValue({ path: '', entries: [{ name: 'README.md', path: 'README.md', type: 'file' }] } as never)
  vi.mocked(projectFilesApi.getProjectFileContent).mockResolvedValue({ path: 'README.md', content: 'Our shop', sha: 's1' } as never)
  vi.mocked(filesApi.listStoredFiles).mockResolvedValue([{ name: 'menu.pdf', path: 'menu.pdf', type: 'file', size: 4 }] as never)
})

describe('a project\'s files', () => {
  it('opens a file of the repository, in place of the added file that was being looked at', async () => {
    render(<Queried><ProjectFiles projectId="p1" /></Queried>)
    fireEvent.click(await screen.findByRole('button', { name: 'Open menu.pdf' }))
    expect(await screen.findByTestId('stored-file-preview')).toBeInTheDocument()
    fireEvent.click(await screen.findByText('README.md'))
    expect(await screen.findByText('Our shop')).toBeInTheDocument()
    expect(projectFilesApi.getProjectFileContent).toHaveBeenCalledWith('p1', 'README.md')
    expect(screen.queryByTestId('stored-file-preview')).toBeNull()
  })
})
