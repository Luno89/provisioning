import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { NewProject } from './index'
import { ProjectList } from '../ProjectList'
import { listTreeTypes } from '../../api/grove'
import { listProjectPeople } from '../../api/people'
import { getProjectRooms } from '../../api/project-channel'
import { useShellStore } from '../../../platform'
import { startBackend } from '../../../../test/backend/site'
import { projectsOf, type ProjectsSide } from '../../../../test/backend/projects'
import { mountEngine, type EngineSite } from '../../../../test/backend/engine'
import { asItOpens, openPage } from '../../../../test/backend/hooks'

let engine: EngineSite = { started: [] }
let side: ProjectsSide | undefined
const backend = await startBackend(async (site) => {
  engine = mountEngine(site)
  side = await projectsOf(site)
})
const owner = await backend.signIn()
await side!.root.ownerIs(owner)
useShellStore.getState().setUser(owner)
const paper = (await listTreeTypes()).find((type) => type.id === 'research-paper')!

const filledIn = async (name: string) => {
  const onOpen = vi.fn<(id: string) => void>()
  const { page, on } = openPage(<NewProject clusters={[]} onOpen={onOpen} onBack={() => undefined} />, { followsSocket: false })
  fireEvent.click(await on(() => screen.queryByRole('radio', { name: new RegExp(`^${paper.label}`) }), asItOpens))
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: name } })
  const made = (button: string) => on(() => onOpen.mock.calls[0]?.[0] ?? null, async () => { fireEvent.click(screen.getByRole('button', { name: button })) })
  return { page, made }
}

describe('the New project page, against the Koala it asks', () => {
  it('makes a project with no repository for a kind that produces an answer, invites who is named, and asks Koala the first message in its room for everyone', async () => {
    const { page, made } = await filledIn('Which queue')
    fireEvent.change(screen.getByLabelText('People to invite'), { target: { value: 'bo@example.com' } })
    fireEvent.change(screen.getByLabelText('What you want'), { target: { value: 'Compare the three queues we could use' } })
    const before = engine.started.length

    const projectId = await made('Make the project')

    const tree = (await backend.db.projects.getTrees()).find((entry) => entry.name === 'Which queue')!
    expect(tree).toMatchObject({ type: 'research-paper', goal: 'Compare the three queues we could use', projectIds: [projectId] })
    expect(projectId).toBe(`project-${tree.id}`)
    const project = (await backend.db.projects.getProjects()).find((entry) => entry.id === projectId)!
    expect(project).toMatchObject({ name: 'Which queue', ownerId: owner.id, appType: 'local', giteaRepo: '' })
    expect((await listProjectPeople(projectId)).invites.map((invite) => invite.email)).toEqual(['bo@example.com'])
    expect((await getProjectRooms(projectId)).general).toMatchObject({ id: `channel-${projectId}` })
    expect(engine.started.slice(before).map((run) => run.args[0])).toMatchObject([{ ticket: { ownerId: owner.id, conversationId: `channel-${projectId}` } }])
    const asked = (await backend.db.engine.getConversation(owner.id, `channel-${projectId}`))?.messages.filter((message) => message.role === 'user').at(-1)
    expect(asked).toMatchObject({ content: 'Compare the three queues we could use' })
    page.unmount()
  })

  it('begins the same kind at once with no project when the person keeps it to themselves, worked by the way every plan is', async () => {
    const { page, made } = await filledIn('Not used')
    fireEvent.click(screen.getByRole('checkbox', { name: /Just for me/ }))
    fireEvent.change(screen.getByLabelText('What you want'), { target: { value: 'Which queue suits one computer?' } })
    const projects = (await backend.db.projects.getProjects()).length

    const placeId = await made('Ask Koala')

    const tree = (await backend.db.projects.getTrees()).find((entry) => entry.id === placeId)!
    expect(tree).toMatchObject({ name: 'Which queue suits one computer?', goal: 'Which queue suits one computer?', type: 'research-paper', projectIds: [] })
    expect(await backend.db.projects.getProjects()).toHaveLength(projects)
    const plan = (await backend.db.projects.getPlanProposals(owner.id)).find((entry) => entry.plan?.treeId === placeId)!
    expect(plan).toMatchObject({ status: 'adopting', plan: { branches: [{ leaves: [{ body: 'Which queue suits one computer?', tasks: [{ description: 'Which queue suits one computer?' }] }] }] } })
    page.unmount()

    const kept = openPage(<ProjectList onOpen={() => undefined} />, { followsSocket: false })
    await kept.on(() => screen.queryByText('Koala is beginning'), asItOpens)
    expect(within(screen.getByRole('region', { name: 'Work without a project' })).getAllByRole('heading', { level: 4 }).map((row) => row.textContent)).toEqual(['Which queue suits one computer?'])
    kept.page.unmount()
  })
})
