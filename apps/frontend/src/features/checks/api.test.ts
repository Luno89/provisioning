import { describe, expect, it, vi } from 'vitest'
vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'put', 'delete'))
import {
  acceptChange, acceptProposal, cancelLevel2Run, deleteScenario, dismissChange, dismissProposal, getCheckProcedure, getLevel2Run, handOverChange,
  makePracticeLive, makeToolNoteLive, retirePractice, retireToolNote, saveScenario, type Scenario,
} from './api'
import { api } from '../../api/client'
import { itAddresses } from '../../test/addressed'
import { answeringApi } from '../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../test/awkward-id'

const verbs = answeringApi(api)
const { get, post, put, delete: del } = verbs
const PROCEDURE = { id: 'p', steps: [] }
const CHANGE = { id: AWKWARD_ID, kind: 'prompt' }

const SCENARIO: Scenario = { id: AWKWARD_ID, name: 'n', describe: 'd', agent: 'koala', procedure: { id: 'p' }, input: { message: 'hi' }, expect: {} }

describe('a check, asked for by an id whatever it carries', () => {
  it('saves the scenario it names', async () => {
    put.mockResolvedValue({ data: { scenario: SCENARIO } })
    await expect(saveScenario(SCENARIO)).resolves.toEqual(SCENARIO)
    expect(put).toHaveBeenCalledWith(`/evals/level2/scenarios/${AWKWARD_SEGMENT}`, SCENARIO)
  })

  it('removes the scenario it names', async () => {
    await deleteScenario(AWKWARD_ID)
    expect(del).toHaveBeenCalledWith(`/evals/level2/scenarios/${AWKWARD_SEGMENT}`)
  })

  it('reads the run it names', async () => {
    get.mockResolvedValue({ data: { id: AWKWARD_ID } })
    await expect(getLevel2Run(AWKWARD_ID)).resolves.toEqual({ id: AWKWARD_ID })
    expect(get).toHaveBeenCalledWith(`/evals/level2/runs/${AWKWARD_SEGMENT}`)
  })

  it('cancels the run it names', async () => {
    await cancelLevel2Run(AWKWARD_ID)
    expect(post).toHaveBeenCalledWith(`/evals/level2/runs/${AWKWARD_SEGMENT}/cancel`, {})
  })
})

const L2 = '/evals/level2'

describe('the changes, practices, tool notes and proposals checks bring, decided by an id whatever it carries', () => {
  itAddresses(verbs, [
    { does: 'reads the procedure of the scenario it names', call: () => getCheckProcedure(AWKWARD_ID), verb: 'get', sent: [`${L2}/scenarios/${AWKWARD_SEGMENT}/procedure`], answer: { procedure: PROCEDURE }, gives: { procedure: PROCEDURE } },
    { does: 'accepts the change it names as it stands', call: () => acceptChange(AWKWARD_ID), verb: 'post', sent: [`${L2}/changes/${AWKWARD_SEGMENT}/accept`, {}], answer: { change: CHANGE }, gives: CHANGE },
    { does: 'accepts the change it names with the prompt the person edited', call: () => acceptChange(AWKWARD_ID, 'be brief'), verb: 'post', sent: [`${L2}/changes/${AWKWARD_SEGMENT}/accept`, { prompt: 'be brief' }], answer: { change: CHANGE }, gives: CHANGE },
    { does: 'hands over the change it names', call: () => handOverChange(AWKWARD_ID), verb: 'post', sent: [`${L2}/changes/${AWKWARD_SEGMENT}/hand-over`, {}], answer: { change: CHANGE }, gives: CHANGE },
    { does: 'dismisses the change it names', call: () => dismissChange(AWKWARD_ID), verb: 'post', sent: [`${L2}/changes/${AWKWARD_SEGMENT}/dismiss`, {}] },
    { does: 'makes the practice it names live', call: () => makePracticeLive(AWKWARD_ID), verb: 'post', sent: [`${L2}/practices/${AWKWARD_SEGMENT}/live`, {}] },
    { does: 'retires the practice it names', call: () => retirePractice(AWKWARD_ID), verb: 'post', sent: [`${L2}/practices/${AWKWARD_SEGMENT}/retire`, {}] },
    { does: 'makes the tool note it names live', call: () => makeToolNoteLive(AWKWARD_ID), verb: 'post', sent: [`${L2}/tool-notes/${AWKWARD_SEGMENT}/live`, {}] },
    { does: 'retires the tool note it names', call: () => retireToolNote(AWKWARD_ID), verb: 'post', sent: [`${L2}/tool-notes/${AWKWARD_SEGMENT}/retire`, {}] },
    { does: 'accepts the proposal it names as proposed', call: () => acceptProposal(AWKWARD_ID), verb: 'post', sent: [`${L2}/proposals/${AWKWARD_SEGMENT}/accept`, {}], answer: { scenario: SCENARIO }, gives: SCENARIO },
    { does: 'accepts the proposal it names with the scenario the person edited', call: () => acceptProposal(AWKWARD_ID, SCENARIO), verb: 'post', sent: [`${L2}/proposals/${AWKWARD_SEGMENT}/accept`, { scenario: SCENARIO }], answer: { scenario: SCENARIO }, gives: SCENARIO },
    { does: 'dismisses the proposal it names', call: () => dismissProposal(AWKWARD_ID), verb: 'post', sent: [`${L2}/proposals/${AWKWARD_SEGMENT}/dismiss`, {}] },
  ])
})
