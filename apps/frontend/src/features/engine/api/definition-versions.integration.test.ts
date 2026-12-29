import { describe, expect, expectTypeOf, it } from 'vitest'
import { getAgent, listDeletedAgents, restoreAgent, saveAgent, deleteAgent } from './agents'
import { compareVersions, DEFINITION_SAVED, listVersions, movedOnIn, openVersion, type Comparison, type DefinitionSaved, type DeletedDefinition, type MovedOn, type OpenedVersion, type VersionView } from './definition-versions'
import { deleteProcedure, getProcedure, listProcedures, restoreProcedure, saveProcedure } from './procedures'
import { startBackend } from '../../../test/backend/site'
import { mountEngine } from '../../../test/backend/engine'
import type { Wire } from '../../../test/backend/wire'
import type * as Backend from '../../../../../backend/src/engine/services/DefinitionVersions'
import { DEFINITION_SAVED as BACKEND_DEFINITION_SAVED, type DefinitionSaved as BackendDefinitionSaved } from '../../../../../backend/src/engine/wiring/definition-changes'
import { arrayWith, objectWith } from '../../../../../backend/src/platform/lib/test-matchers'

const backend = await startBackend((site) => { mountEngine(site) })
await backend.signIn()

expectTypeOf<Wire<Backend.VersionView>>().toExtend<VersionView>()
expectTypeOf<Wire<Backend.OpenedVersion>>().toExtend<OpenedVersion>()
expectTypeOf<Wire<Backend.Comparison>>().toExtend<Comparison>()
expectTypeOf<Wire<Backend.MovedOn>>().toExtend<MovedOn>()
expectTypeOf<Wire<Backend.DeletedDefinition>>().toExtend<DeletedDefinition>()
expectTypeOf<Wire<BackendDefinitionSaved>>().toExtend<DefinitionSaved>()

describe('the versions of a procedure, as the browser asks for them', () => {
  it('refuses a save made from a version that is no longer the newest, and lists, opens, compares and restores what was saved', async () => {
    const [first] = (await listProcedures()).procedures
    const id = first!.id
    const { procedure, contentName: builtIn } = await getProcedure(id)
    const one = await saveProcedure({ ...procedure, name: 'One' }, builtIn)
    const two = await saveProcedure({ ...procedure, name: 'Two' }, one.saved ? one.contentName : undefined)
    expect([one.saved, two.saved]).toEqual([true, true])

    const stale = await saveProcedure({ ...procedure, name: 'Mine' }, one.saved ? one.contentName : undefined)
    expect(stale).toMatchObject({ saved: false, movedOn: { newest: { name: two.saved && two.contentName }, since: [{ changed: ['The name went from "One" to "Two"'] }] } })

    expect(await saveProcedure({ ...procedure, name: 'Two' }, two.saved ? two.contentName : undefined)).toMatchObject({ saved: true, unchanged: true, contentName: two.saved && two.contentName })

    const versions = await listVersions('procedure', id)
    expect(versions.map((version) => version.by.kind)).toEqual(['person', 'person'])
    const [newest, earlier] = versions
    expect(await openVersion('procedure', id, earlier!.name)).toMatchObject({ version: { number: earlier!.number }, contents: { name: 'One' } })
    expect(await compareVersions('procedure', id, String(earlier!.number), String(newest!.number))).toMatchObject({ changed: ['The name went from "One" to "Two"'] })

    const restored = await restoreProcedure(id, String(earlier!.number), newest!.name)
    expect(restored).toMatchObject({ saved: true, procedure: { name: 'One', version: String(newest!.number + 1) } })
    await deleteProcedure(id)
    expect((await listProcedures()).deleted).toEqual([])
  })

  it('lists a procedure that was deleted and has no built-in, so it can be brought back', async () => {
    const [first] = (await listProcedures()).procedures
    const { procedure } = await getProcedure(first!.id)
    expect(await saveProcedure({ ...procedure, id: 'gone-one' })).toMatchObject({ saved: true })
    await deleteProcedure('gone-one')
    expect((await listProcedures()).deleted).toEqual([objectWith({ id: 'gone-one', last: 1 })])
    expect(await restoreProcedure('gone-one', '1')).toMatchObject({ saved: true, procedure: { version: '2' } })
  })
})

describe('the versions of an agent, as the browser asks for them', () => {
  it('refuses a stale save saying who saved what since, and restores an old version as a new one', async () => {
    const koala = await getAgent('koala')
    const one = await saveAgent({ ...koala, slug: 'digger', name: 'Digger', contentName: undefined })
    const two = await saveAgent({ ...one, prompt: 'Dig deeper.' })
    const refused = await saveAgent({ ...one, prompt: 'Mine.' }).catch((error: unknown) => movedOnIn(error))
    expect(refused).toMatchObject({ newest: { name: two.contentName }, since: [{ number: 2, by: { kind: 'person' } }] })

    expect(await restoreAgent('digger', '1', two.contentName)).toMatchObject({ version: '3', contentName: one.contentName })
    await deleteAgent('digger')
    expect(await listDeletedAgents()).toEqual(arrayWith([objectWith({ id: 'digger', last: 3 })]))
  })

  it('reads nothing newer in an error that is about something else', () => {
    expect(movedOnIn(new Error('the network is down'))).toBeUndefined()
    expect(movedOnIn({ response: { status: 400, data: { error: 'no' } } })).toBeUndefined()
  })
})

describe('the event that says something was saved elsewhere', () => {
  it('goes by the name the server sends it under', () => {
    expect(DEFINITION_SAVED).toBe(BACKEND_DEFINITION_SAVED)
  })
})
