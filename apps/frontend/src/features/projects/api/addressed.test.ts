import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'put', 'get', 'post', 'patch', 'delete'))
import {
  cancelLeaf, deleteBranch, deleteLeaf, deleteTree, getTreeModels, getTreeRun, getTreeWorkspace, getTreeWorkspaceFile, orderFeatures, orderStories,
  releaseTreeWorkspace, retryLeaf, runTree, saveTreeWorkspaceFile, setTreeModel, settleLeaf, stopTreeRun, updateTreeType,
} from './grove'
import { approvePlan, rejectPlan } from './plans'
import { deleteProjectFile, dropIntoRepository, getProjectFileContent, listProjectFiles, saveProjectFileContent } from './project-files'
import { askBuildAgain, getPipelineLog, listProjectRuns, patchProject, promoteRun, withdrawBuild } from './projects'
import { dismissSecretRequest, submitSecret } from './secret-requests'
import { api } from '../../../api/client'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const TREE = `/trees/${AWKWARD_SEGMENT}`
const PROJECT = `/projects/${AWKWARD_SEGMENT}`

const { get, post, put, patch, delete: del } = answeringApi(api, { rows: [] })

describe('a tree and its work, asked about by an id whatever it carries', () => {
  it('reads and changes the tree it names', async () => {
    await getTreeWorkspace(AWKWARD_ID)
    await releaseTreeWorkspace(AWKWARD_ID)
    await getTreeWorkspaceFile(AWKWARD_ID)
    await saveTreeWorkspaceFile(AWKWARD_ID, { languages: ['node'] })
    await getTreeRun(AWKWARD_ID)
    await runTree(AWKWARD_ID)
    await stopTreeRun(AWKWARD_ID)
    await getTreeModels(AWKWARD_ID)
    await setTreeModel(AWKWARD_ID, 'koala', null)
    await deleteTree(AWKWARD_ID)
    await orderFeatures(AWKWARD_ID, ['b'])
    expect(get).toHaveBeenCalledWith(`${TREE}/workspace`)
    expect(del).toHaveBeenCalledWith(`${TREE}/workspace`)
    expect(get).toHaveBeenCalledWith(`${TREE}/workspace-file`)
    expect(put).toHaveBeenCalledWith(`${TREE}/workspace-file`, { file: { languages: ['node'] } })
    expect(get).toHaveBeenCalledWith(`${TREE}/run`)
    expect(post).toHaveBeenCalledWith(`${TREE}/run`)
    expect(post).toHaveBeenCalledWith(`${TREE}/run/stop`)
    expect(get).toHaveBeenCalledWith(`${TREE}/models`)
    expect(put).toHaveBeenCalledWith(`${TREE}/models`, { agent: 'koala', modelId: null })
    expect(del).toHaveBeenCalledWith(TREE)
    expect(put).toHaveBeenCalledWith(`${TREE}/order`, { branchIds: ['b'] })
  })

  it('removes, orders and settles the branches and leaves it names, and changes the tree type it names', async () => {
    await deleteBranch(AWKWARD_ID)
    await orderStories(AWKWARD_ID, ['l'])
    await deleteLeaf(AWKWARD_ID)
    await cancelLeaf(AWKWARD_ID)
    await settleLeaf(AWKWARD_ID, 'verified')
    await retryLeaf(AWKWARD_ID)
    await updateTreeType(AWKWARD_ID, { label: 'n' })
    expect(del).toHaveBeenCalledWith(`/branches/${AWKWARD_SEGMENT}`)
    expect(put).toHaveBeenCalledWith(`/branches/${AWKWARD_SEGMENT}/order`, { leafIds: ['l'] })
    expect(del).toHaveBeenCalledWith(`/leaves/${AWKWARD_SEGMENT}`)
    expect(post).toHaveBeenCalledWith(`/leaves/${AWKWARD_SEGMENT}/cancel`, {})
    expect(post).toHaveBeenCalledWith(`/leaves/${AWKWARD_SEGMENT}/settle`, { verdict: 'verified' })
    expect(post).toHaveBeenCalledWith(`/leaves/${AWKWARD_SEGMENT}/retry`, {})
    expect(put).toHaveBeenCalledWith(`/tree-types/${AWKWARD_SEGMENT}`, { label: 'n' })
  })

  it('approves and rejects the plan it names, and answers and dismisses the secret request it names', async () => {
    await approvePlan(AWKWARD_ID)
    await rejectPlan(AWKWARD_ID)
    await submitSecret(AWKWARD_ID, 'v')
    await dismissSecretRequest(AWKWARD_ID)
    expect(post).toHaveBeenCalledWith(`/plans/${AWKWARD_SEGMENT}/approve`)
    expect(post).toHaveBeenCalledWith(`/plans/${AWKWARD_SEGMENT}/reject`, {})
    expect(post).toHaveBeenCalledWith(`/secret-requests/${AWKWARD_SEGMENT}/submit`, { value: 'v' })
    expect(post).toHaveBeenCalledWith(`/secret-requests/${AWKWARD_SEGMENT}/dismiss`)
  })
})

describe('a project, asked about by an id whatever it carries', () => {
  it('changes the project and its runs it names', async () => {
    await patchProject(AWKWARD_ID, { name: 'n' })
    await listProjectRuns(AWKWARD_ID)
    await getPipelineLog(AWKWARD_ID)
    await askBuildAgain(AWKWARD_ID, AWKWARD_ID)
    await withdrawBuild(AWKWARD_ID, AWKWARD_ID)
    await promoteRun(AWKWARD_ID, AWKWARD_ID)
    expect(patch).toHaveBeenCalledWith(PROJECT, { name: 'n' })
    expect(get).toHaveBeenCalledWith(`${PROJECT}/runs`)
    expect(get).toHaveBeenCalledWith(`/logs/pipeline/${AWKWARD_SEGMENT}`)
    expect(post).toHaveBeenCalledWith(`${PROJECT}/runs/${AWKWARD_SEGMENT}/ask`)
    expect(del).toHaveBeenCalledWith(`${PROJECT}/runs/${AWKWARD_SEGMENT}/ask`)
    expect(post).toHaveBeenCalledWith(`${PROJECT}/runs/${AWKWARD_SEGMENT}/promote`, {})
  })

  it('reads and changes the files of the project it names', async () => {
    await listProjectFiles(AWKWARD_ID, 'src')
    await getProjectFileContent(AWKWARD_ID, 'a.ts')
    await saveProjectFileContent(AWKWARD_ID, { path: 'a.ts', content: 'x', sha: 's' })
    await deleteProjectFile(AWKWARD_ID, 'a.ts', 's')
    await dropIntoRepository(AWKWARD_ID, { dir: '' }, [])
    expect(get).toHaveBeenCalledWith(`${PROJECT}/files`, { params: { path: 'src' } })
    expect(get).toHaveBeenCalledWith(`${PROJECT}/files/content`, { params: { path: 'a.ts' } })
    expect(put).toHaveBeenCalledWith(`${PROJECT}/files/content`, { path: 'a.ts', content: 'x', sha: 's' })
    expect(del).toHaveBeenCalledWith(`${PROJECT}/files/content`, { params: { path: 'a.ts', sha: 's' } })
    expect(post.mock.calls.at(-1)?.[0]).toBe(`${PROJECT}/files/drop`)
  })
})
