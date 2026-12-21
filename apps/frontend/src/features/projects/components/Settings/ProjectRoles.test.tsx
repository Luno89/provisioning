import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProjectRoles } from './ProjectRoles'
import type { ProjectRole } from '../../api/people'
import { api } from '../../../../api/client'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../../../api/client', async (importOriginal) => (await import('../../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put'))

const COLLABORATOR: ProjectRole = { id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }
const refusing = (status: number, error: string) => Object.assign(new Error(error), { isAxiosError: true, response: { status, data: { error } } })

const renderRoles = (roles: ProjectRole[] = [COLLABORATOR]) => {
  vi.mocked(api.get).mockResolvedValue({ data: { roles } })
  vi.mocked(api.put).mockImplementation((_url, body) => Promise.resolve({ data: body }))
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ProjectRoles projectId="p1" />
    </QueryClientProvider>,
  )
}

const roleNamed = (name: string) => screen.getByRole('group', { name })

describe('Roles, in a project\'s settings', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('says it could not read the roles, with Try again, and shows them once Koala answers', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    renderRoles()
    await saysItCouldNotRead('roles', 'Request failed with status code 502', () => screen.findByRole('group', { name: 'Collaborator' }))
  })

  it('shows each role with what it lets someone do, and which one people get when they join', async () => {
    renderRoles()
    const role = await screen.findByRole('group', { name: 'Collaborator' })
    expect(within(role).getByRole('checkbox', { name: 'Work on its board and plans' })).toHaveProperty('checked', true)
    expect(within(role).getByRole('checkbox', { name: 'Put its builds live' })).toHaveProperty('checked', false)
    expect(within(role).getByRole('radio', { name: 'Given to people when they join' })).toHaveProperty('checked', true)
    expect(vi.mocked(api.get)).toHaveBeenCalledWith('/projects/p1/roles')
  })

  it('adds a role, names it, gives it what it may do and makes it the default, then saves them all', async () => {
    renderRoles()
    await screen.findByRole('group', { name: 'Collaborator' })
    fireEvent.click(screen.getByRole('button', { name: 'Add a role' }))
    fireEvent.change(screen.getByLabelText('Name of the new role'), { target: { value: 'Builder' } })
    const builder = roleNamed('Builder')
    fireEvent.click(within(builder).getByRole('checkbox', { name: 'Build it' }))
    fireEvent.click(within(builder).getByRole('checkbox', { name: 'Work on its board and plans' }))
    fireEvent.click(within(builder).getByRole('radio', { name: 'Given to people when they join' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save the roles' }))
    await waitFor(() => expect(vi.mocked(api.put)).toHaveBeenCalledWith('/projects/p1/roles', {
      roles: [
        { id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'] },
        { id: 'role-2', name: 'Builder', actions: ['work', 'build'], default: true },
      ],
    }))
    expect(await screen.findByText('Saved.')).toBeDefined()
  })

  it('removes a role only while another is left and it is not the default', async () => {
    renderRoles([COLLABORATOR, { id: 'viewer', name: 'Viewer', actions: ['message'] }])
    await screen.findByRole('group', { name: 'Viewer' })
    expect(within(roleNamed('Collaborator')).getByRole('button', { name: 'Remove Collaborator' })).toHaveProperty('disabled', true)
    fireEvent.click(within(roleNamed('Viewer')).getByRole('button', { name: 'Remove Viewer' }))
    expect(screen.queryByRole('group', { name: 'Viewer' })).toBeNull()
  })

  it('says why a change was refused, in the server\'s words, naming who holds a role being removed', async () => {
    renderRoles([COLLABORATOR, { id: 'viewer', name: 'Viewer', actions: ['message'] }])
    await screen.findByRole('group', { name: 'Viewer' })
    vi.mocked(api.put).mockRejectedValueOnce(refusing(409, 'Viewer is held by bo@example.com; give them another role before removing it.'))
    fireEvent.click(within(roleNamed('Viewer')).getByRole('button', { name: 'Remove Viewer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save the roles' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Viewer is held by bo@example.com; give them another role before removing it.')
  })
})
