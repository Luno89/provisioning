import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { TreeAutoMode } from './Settings'
import { TreeModels } from './Workspace/TreeModels'
import { TreeDeletePanel } from './Workspace/TreeDeletePanel'
import { FeatureDelete } from './Board/FeatureDelete'
import { StoryTasks } from './Board/StoryTasks'
import { createTree, deleteBranch, deleteLeaf, deleteTree } from '../api/grove'
import { listTasks } from '../../engine'
import { useShellStore } from '../../platform'
import { startBackend } from '../../../test/backend/site'
import { projectsOf } from '../../../test/backend/projects'
import { mountEngine } from '../../../test/backend/engine'
import { asItOpens, openPage } from '../../../test/backend/hooks'
import { machinesOf } from '../../../test/backend/machines'
import { mountModels } from '../../../test/backend/models'
import { localAgentsRouter } from '../../../../../backend/src/machines/routes/local-agents'

const backend = await startBackend(async (site) => {
  await projectsOf(site)
  mountEngine(site)
  const side = await machinesOf(site)
  mountModels(site, side)
  site.api.use('/mesh/local-agents', localAgentsRouter({ machines: side.machines }))
})
const owner = await backend.signIn()
useShellStore.getState().setUser(owner)
const now = new Date().toISOString()

const opened = (part: ReactNode) => openPage(part, { followsSocket: false })

const aTree = async (name: string): Promise<string> => (await createTree<{ id: string }>({ name, type: 'research-paper' })).id

describe('a tree\'s settings and board, when what they show was deleted in another tab', () => {
  it('says the tree\'s models cannot be read once the tree is gone', async () => {
    const treeId = await aTree('Gone before opening')
    await deleteTree(treeId)
    const { page, on } = opened(<TreeModels treeId={treeId} />)
    expect((await on(() => screen.queryByRole('alert'), asItOpens)).textContent).toBe('Koala could not read its agents\' models: Tree not foundTry again')
    page.unmount()
  })

  it('says a model choice was not saved once the tree is gone', async () => {
    const treeId = await aTree('Choosing its models')
    const { page, on } = opened(<TreeModels treeId={treeId} />)
    const [change] = await on(() => { const found = screen.queryAllByRole('button', { name: 'Change' }); return found.length ? found : null }, asItOpens)
    await deleteTree(treeId)
    await userEvent.click(change!)
    const refused = await on(() => screen.queryByRole('alert'), () => userEvent.click(screen.getByRole('button', { name: /^Its own/ })))
    expect(refused.textContent).toBe('Tree not found')
    expect(refused.closest('[data-testid="tree-model-row"]')).not.toBeNull()
    page.unmount()
  })

  it('says why auto mode could not be switched on once the tree is gone', async () => {
    const treeId = await aTree('Switching auto mode')
    const { page, on } = opened(<TreeAutoMode treeId={treeId} />)
    const auto = await on(() => { const box = screen.queryByRole<HTMLInputElement>('checkbox', { name: 'Auto mode' }); return box && !box.disabled ? box : null }, asItOpens)
    await deleteTree(treeId)
    const refused = await on(() => screen.queryByRole('alert'), () => userEvent.click(auto))
    expect(refused.textContent).toBe('Tree not found')
    expect(refused.closest('[data-testid="auto-mode"]')).not.toBeNull()
    page.unmount()
  })

  it('says the tree could not be deleted once it was deleted elsewhere, and stays', async () => {
    const treeId = await aTree('Deleted twice')
    let left = false
    const { page, on } = opened(<TreeDeletePanel treeId={treeId} treeName="Deleted twice" onDeleted={() => { left = true }} />)
    await userEvent.click(screen.getByRole('button', { name: /Delete this tree/ }))
    await deleteTree(treeId)
    expect((await on(() => screen.queryByRole('alert'), () => userEvent.click(screen.getByRole('button', { name: 'Delete tree' })))).textContent).toBe('The tree could not be deleted: Tree not found')
    expect(left).toBe(false)
    page.unmount()
  })

  it('says a feature could not be deleted once it was deleted elsewhere', async () => {
    const treeId = await aTree('With a feature')
    await backend.db.projects.saveBranch({ id: 'feature-gone', ownerId: owner.id, treeId, title: 'Feature', createdAt: now, updatedAt: now })
    let left = false
    const { page, on } = opened(<FeatureDelete branchId="feature-gone" title="Feature" onDeleted={() => { left = true }} />)
    await userEvent.click(screen.getByRole('button', { name: /Delete this feature/ }))
    await deleteBranch('feature-gone')
    expect((await on(() => screen.queryByRole('alert'), () => userEvent.click(screen.getByRole('button', { name: 'Delete feature' })))).textContent).toBe('Branch not found')
    expect(left).toBe(false)
    page.unmount()
  })

  it('says a proposed task could not be accepted once its story was deleted', async () => {
    const treeId = await aTree('With a story')
    await backend.db.projects.saveBranch({ id: 'feature-of-story', ownerId: owner.id, treeId, title: 'Feature', createdAt: now, updatedAt: now })
    await backend.db.projects.saveLeaf({ id: 'story-gone', ownerId: owner.id, branchId: 'feature-of-story', title: 'Story', status: 'pending', createdAt: now, updatedAt: now })
    await backend.db.projects.saveTask({ id: 'task-of-story', ownerId: owner.id, leafId: 'story-gone', title: 'Measure the GPU', doneMeans: 'a number', dependsOn: [], status: 'proposed', runs: [], createdAt: now, updatedAt: now })
    const tasks = (await listTasks()).filter((task) => task.id === 'task-of-story')
    const { page, on } = opened(<StoryTasks tasks={tasks} />)
    await deleteLeaf('story-gone')
    expect((await on(() => screen.queryByRole('alert'), () => userEvent.click(screen.getByRole('button', { name: 'Accept “Measure the GPU”' })))).textContent).toBe('No such task')
    page.unmount()
  })
})
