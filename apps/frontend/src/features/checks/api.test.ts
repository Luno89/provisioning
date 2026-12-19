import { describe, expect, it, vi } from 'vitest'
vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'put', 'delete'))
import { cancelLevel2Run, deleteScenario, getLevel2Run, saveScenario, type Scenario } from './api'
import { api } from '../../api/client'
import { answeringApi } from '../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../test/awkward-id'

const { get, post, put, delete: del } = answeringApi(api)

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
