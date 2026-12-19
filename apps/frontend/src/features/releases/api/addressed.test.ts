import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put'))
import { getProjectRelease, setProjectRelease } from './release-settings'
import { api } from '../../../api/client'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const { get, put } = answeringApi(api)

describe('how a project is released, asked about by an id whatever it carries', () => {
  it('reads and sets the release of the project it names', async () => {
    await getProjectRelease(AWKWARD_ID)
    await setProjectRelease(AWKWARD_ID, null)
    expect(get).toHaveBeenCalledWith(`/release-settings/projects/${AWKWARD_SEGMENT}`)
    expect(put).toHaveBeenCalledWith(`/release-settings/projects/${AWKWARD_SEGMENT}`, { release: null })
  })
})
