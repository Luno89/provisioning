import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'put', 'get', 'post', 'delete'))
import { approveDesign, changeDesign, getDesignPages, getDesigns, takeDesignBack } from './designs'
import {
  addEpic, addStory, askAlone, cancelLeaf, deleteBranch, deleteLeaf, deleteTree, getTreeModels, getTreeRun, getTreeWorkspace, getTreeWorkspaceFile, makeTreeProject,
  orderFeatures, orderStories, getTreeTypeDescription, releaseTreeWorkspace, retryLeaf, runTree, saveTreeWorkspaceFile, setStoryPoints, setTreeModel, settleLeaf,
  stopTreeRun, updateTreeType,
} from './grove'
import { openItemChat } from './item-chats'
import { listProjectMembers } from './people'
import { approvePlan, rejectPlan } from './plans'
import { getProjectRooms, postChannelMessage, startProjectChat } from './project-channel'
import { deleteProjectFile, dropIntoRepository, getProjectFileContent, listProjectFiles, saveProjectFileContent } from './project-files'
import {
  askBuildAgain, deleteProject, getPipelineLog, getProjectRemoval, listProjectRuns, promoteRun, purgeProject, restoreProject, turnPoints, withdrawBuild,
} from './projects'
import { dismissSecretRequest, submitSecret } from './secret-requests'
import { getRunDrawing, getWorkedBy } from './story-reads'
import { getKept, searchTalk } from './talk'
import { api } from '../../../api/client'
import { itAddresses } from '../../../test/addressed'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const TREE = `/trees/${AWKWARD_SEGMENT}`
const PROJECT = `/projects/${AWKWARD_SEGMENT}`

const verbs = answeringApi(api, { rows: [] })
const { get, post, put, delete: del } = verbs
const ATTACHMENT = { fileId: 'f1', name: 'a.png', type: 'image/png' }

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
    await turnPoints(AWKWARD_ID, true)
    await listProjectRuns(AWKWARD_ID)
    await getPipelineLog(AWKWARD_ID)
    await askBuildAgain(AWKWARD_ID, AWKWARD_ID)
    await withdrawBuild(AWKWARD_ID, AWKWARD_ID)
    await promoteRun(AWKWARD_ID, AWKWARD_ID)
    expect(put).toHaveBeenCalledWith(`${PROJECT}/points`, { on: true })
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

describe('a project\'s removal, channel and chats, reached by an id whatever it carries', () => {
  itAddresses(verbs, [
    { does: 'reads what removing the project it names would remove', call: () => getProjectRemoval(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/removal`], answer: { trees: 1 }, gives: { trees: 1 } },
    { does: 'restores the project it names', call: () => restoreProject(AWKWARD_ID), verb: 'post', sent: [`${PROJECT}/restore`], answer: { id: AWKWARD_ID }, gives: { id: AWKWARD_ID } },
    { does: 'purges the project it names once its name is confirmed', call: () => purgeProject(AWKWARD_ID, 'my project'), verb: 'post', sent: [`${PROJECT}/purge`, { confirm: 'my project' }], gives: undefined },
    { does: 'deletes the project it names in the way the person chose', call: () => deleteProject(AWKWARD_ID, 'my project', 'archive'), verb: 'delete', sent: [PROJECT, { data: { confirm: 'my project', mode: 'archive' } }], answer: { deletion: { state: 'archived' } }, gives: { state: 'archived' } },
    { does: 'reads the rooms of the project it names', call: () => getProjectRooms(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/rooms`], answer: { general: { id: 'c', title: 'Shop' }, chats: [] }, gives: { general: { id: 'c', title: 'Shop' }, chats: [] } },
    { does: 'posts to the conversation it names', call: () => postChannelMessage(AWKWARD_ID, 'hello'), verb: 'post', sent: [`/conversations/${AWKWARD_SEGMENT}/messages`, { content: 'hello' }], gives: undefined },
    { does: 'posts to the conversation it names with what the person attached', call: () => postChannelMessage(AWKWARD_ID, 'see', [ATTACHMENT]), verb: 'post', sent: [`/conversations/${AWKWARD_SEGMENT}/messages`, { content: 'see', attachments: [ATTACHMENT] }] },
    { does: 'opens the chat of the story it names', call: () => openItemChat('story', AWKWARD_ID), verb: 'post', sent: [`/items/story/${AWKWARD_SEGMENT}/chat`, {}], answer: { id: 'c', title: 't' }, gives: { id: 'c', title: 't' } },
    { does: 'starts a chat in the project it names', call: () => startProjectChat(AWKWARD_ID), verb: 'post', sent: [`${PROJECT}/rooms`, {}], answer: { id: 'c', title: 'New chat' }, gives: { id: 'c', title: 'New chat' } },
    { does: 'reads who is on the project it names', call: () => listProjectMembers(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/members`], answer: { members: [{ personId: 'p' }] }, gives: { members: [{ personId: 'p' }] } },
    { does: 'reads what was kept from the talk of the project it names', call: () => getKept(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/kept`], answer: { kept: [{ id: 'k' }] }, gives: [{ id: 'k' }] },
    { does: 'searches the talk of the project it names for the words', call: () => searchTalk(AWKWARD_ID, 'blue & red'), verb: 'get', sent: [`${PROJECT}/talk/search`, { params: { q: 'blue & red' } }], answer: { found: [], more: 2 }, gives: { found: [], more: 2 } },
    { does: 'reads the description of the tree type it names', call: () => getTreeTypeDescription(AWKWARD_ID), verb: 'get', sent: [`/tree-types/${AWKWARD_SEGMENT}/description`], answer: { text: 'how it grows' }, gives: 'how it grows' },
  ])
})

const DESIGN = `${PROJECT}/designs/${AWKWARD_SEGMENT}`
const CHOICE = { optionId: 'o1', version: 2 }

describe('a project\'s designs, reached by ids whatever they carry', () => {
  itAddresses(verbs, [
    { does: 'lists the designs of the project it names', call: () => getDesigns(AWKWARD_ID), verb: 'get', sent: [`${PROJECT}/designs`], answer: { designs: [{ id: 'd' }] }, gives: [{ id: 'd' }] },
    { does: 'reads the pages of the option and version it names', call: () => getDesignPages(AWKWARD_ID, AWKWARD_ID, CHOICE), verb: 'get', sent: [`${DESIGN}/pages`, { params: { option: 'o1', version: 2 } }], answer: { pages: [{ name: 'Home', html: '<p>' }] }, gives: [{ name: 'Home', html: '<p>' }] },
    { does: 'saves changed pages as a new version of the option it names', call: () => changeDesign(AWKWARD_ID, AWKWARD_ID, CHOICE, [{ page: 0, html: '<b>' }]), verb: 'post', sent: [`${DESIGN}/versions`, { option: 'o1', version: 2, pages: [{ page: 0, html: '<b>' }] }], answer: { version: 3 }, gives: { version: 3 } },
    { does: 'approves the option and version it names', call: () => approveDesign(AWKWARD_ID, AWKWARD_ID, CHOICE), verb: 'post', sent: [`${DESIGN}/approval`, { option: 'o1', version: 2 }], gives: undefined },
    { does: 'takes the approval of the design it names back', call: () => takeDesignBack(AWKWARD_ID, AWKWARD_ID), verb: 'delete', sent: [`${DESIGN}/approval`], gives: undefined },
  ])
})

describe('the work of a tree, asked for and shown by ids whatever they carry', () => {
  const ASKED = { question: 'why is it slow?', type: 'research', version: 'v1' }
  itAddresses(verbs, [
    { does: 'asks for work of its own with the question, its type and the version chosen', call: () => askAlone(ASKED), verb: 'post', sent: ['/trees/asked', ASKED], answer: { id: 't' }, gives: { id: 't' } },
    { does: 'makes the tree it names a project', call: () => makeTreeProject(AWKWARD_ID), verb: 'post', sent: [`${TREE}/project`, {}], answer: { id: AWKWARD_ID }, gives: { id: AWKWARD_ID } },
    { does: 'adds an epic to the tree it names', call: () => addEpic(AWKWARD_ID, 'Checkout'), verb: 'post', sent: [`${TREE}/epics`, { title: 'Checkout' }], answer: { id: 'b' }, gives: { id: 'b' } },
    { does: 'adds a story to the epic it names', call: () => addStory(AWKWARD_ID, { title: 'Pay', body: 'by card' }), verb: 'post', sent: [`/branches/${AWKWARD_SEGMENT}/stories`, { title: 'Pay', body: 'by card' }], answer: { id: 'l' }, gives: { id: 'l' } },
    { does: 'sets the points of the story it names', call: () => setStoryPoints(AWKWARD_ID, 5), verb: 'put', sent: [`/leaves/${AWKWARD_SEGMENT}/points`, { points: 5 }], gives: undefined },
    { does: 'takes the points of the story it names away', call: () => setStoryPoints(AWKWARD_ID, null), verb: 'put', sent: [`/leaves/${AWKWARD_SEGMENT}/points`, { points: null }], gives: undefined },
    { does: 'reads the drawing of the run it names', call: () => getRunDrawing(AWKWARD_ID, AWKWARD_ID), verb: 'get', sent: [`/turns/${AWKWARD_SEGMENT}/runs/${AWKWARD_SEGMENT}/procedure`], answer: { steps: [] }, gives: { steps: [] } },
    { does: 'reads who works on the tree it names', call: () => getWorkedBy(AWKWARD_ID), verb: 'get', sent: [`${TREE}/worked-by`], answer: { agent: { slug: 'koala' } }, gives: { agent: { slug: 'koala' } } },
  ])
})
