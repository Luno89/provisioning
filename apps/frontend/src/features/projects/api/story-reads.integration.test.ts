import { describe, expect, expectTypeOf, it } from 'vitest'
import { DO_ONE_TASK_V2, type ProcedureDrawing } from '@koala/agent-engine/procedure'
import { getRunDrawing, getWorkedBy, listStoryEndings, type RunDrawing, type WorkedBy } from './story-reads'
import { getProcedure, listProcedures } from '../../engine/api/procedures'
import { listVersions, openVersion } from '../../engine/api/definition-versions'
import { readDocument } from '../../engine/api/documents'
import { getRunUsed } from '../../engine/api/engine'
import type { RunEnding } from '../../engine'
import type { StoryReads, WorkedBy as BackendWorkedBy } from '../../../../../backend/src/projects/services/StoryReads'
import { ownersPeople } from '../../../test/backend/projects'
import type { Wire } from '../../../test/backend/wire'

const { backend, side, ownersProject } = await ownersPeople({ role: 'instance' })
const shop = await ownersProject('Shop')
const books = await ownersProject('Books')
const OWNER = (await backend.db.projects.getProjects()).find((project) => project.id === shop)!.ownerId!
const TURN = 'grove-run-t-shop~a1'
const RUN = `${TURN}-executor-1`

expectTypeOf<Wire<BackendWorkedBy>>().toExtend<WorkedBy>()
expectTypeOf<ProcedureDrawing>().toExtend<RunDrawing>()
expectTypeOf<Wire<Awaited<ReturnType<StoryReads['endings']>>>>().toExtend<RunEnding[]>()

for (const [project, tree] of [[shop, 't-shop'], [books, 't-books']] as const) {
  await backend.db.projects.saveTree({ id: tree, ownerId: OWNER, name: tree, type: 'api-service', projectIds: [project], createdAt: 't', updatedAt: 't' })
  await backend.db.projects.saveBranch({ id: `b-${tree}`, ownerId: OWNER, treeId: tree, title: 'epic', createdAt: 't', updatedAt: 't' })
  await backend.db.projects.saveLeaf({ id: `l-${tree}`, ownerId: OWNER, branchId: `b-${tree}`, title: 'story', status: 'succeeded', claim: { evidence: 'x', commit: 'c'.repeat(40), files: ['answer.md'], at: 't' }, createdAt: 't', updatedAt: 't' })
}
await side.runs.start({ ownerId: OWNER, agentSlug: 'executor', procedureId: DO_ONE_TASK_V2.id, runId: RUN, message: 'Do the story.', startedBy: 'person' })
await backend.db.engine.saveRunEnded({ runId: RUN, ownerId: OWNER, ended: { how: 'finished', at: 't' } } as never)

describe('what works a project\'s stories, as its board reads it', () => {
  it('shows someone on the project the steps of the run\'s own copy, how it ended and what works the plan, and none of the owner\'s procedures', async () => {
    await backend.signInOn({ id: shop, name: 'Shop' }, 'bo@example.com')
    const drawing = await getRunDrawing(TURN, RUN)
    expect(drawing.withheld).toBe(true)
    expect(drawing.procedure.nodes.map((node) => node.id)).toEqual(DO_ONE_TASK_V2.nodes.map((node) => node.id))
    expect(await listStoryEndings(TURN, [RUN])).toEqual([{ runId: RUN, ended: { how: 'finished', at: 't' } }])
    expect(await getWorkedBy('t-shop')).toMatchObject({ agent: { slug: expect.any(String) as string }, procedure: { id: expect.any(String) as string, name: expect.any(String) as string } })
    await expect(getProcedure(DO_ONE_TASK_V2.id)).rejects.toMatchObject({ response: { status: 403 } })
    await expect(listProcedures()).rejects.toMatchObject({ response: { status: 403 } })
  })

  it('opens to them no version of the agent or the procedure, nor which versions the run used', async () => {
    await backend.signInOn({ id: shop, name: 'Shop' }, 'di@example.com')
    for (const [kind, id] of [['agent', 'executor'], ['procedure', DO_ONE_TASK_V2.id]] as const) {
      await expect(listVersions(kind, id)).rejects.toMatchObject({ response: { status: 403 } })
      await expect(openVersion(kind, id, '1')).rejects.toMatchObject({ response: { status: 403 } })
    }
    await expect(getRunUsed(RUN)).rejects.toMatchObject({ response: { status: 403 } })
  })

  it('has nothing of a project the person is not on, and no file a story of theirs did not write', async () => {
    await backend.signInOn({ id: books, name: 'Books' }, 'cy@example.com')
    await expect(getRunDrawing(TURN, RUN)).rejects.toMatchObject({ response: { status: 404 } })
    await expect(listStoryEndings(TURN, [RUN])).rejects.toMatchObject({ response: { status: 404 } })
    await expect(getWorkedBy('t-shop')).rejects.toMatchObject({ response: { status: 404 } })
    await expect(readDocument({ workspace: 'tree-t-shop', path: 'answer.md', at: 'c'.repeat(40), story: 'l-t-shop' })).rejects.toMatchObject({ response: { status: 404, data: { error: 'There is no such story.' } } })
    await expect(readDocument({ workspace: 'tree-t-books', path: '.env', at: 'c'.repeat(40), story: 'l-t-books' })).rejects.toMatchObject({ response: { status: 404, data: { error: 'This story wrote no .env.' } } })
  })

  it('gives the owner every step whole', async () => {
    await backend.signIn()
    const drawing = await getRunDrawing(TURN, RUN)
    expect(drawing.withheld).toBe(false)
    expect(drawing.procedure.nodes).toEqual(DO_ONE_TASK_V2.nodes)
    expect(drawing.procedure.flow).toEqual(DO_ONE_TASK_V2.flow)
  })
})
