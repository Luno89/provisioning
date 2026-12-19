import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'post'))
import { setMyKoalaUpAgain } from './instances'
import { api } from '../../../api/client'
import { answeringApi } from '../../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'

const { post } = answeringApi(api, { id: AWKWARD_ID })

describe('a Koala, asked about by an id whatever it carries', () => {
  it('sets up again the Koala it names', async () => {
    await expect(setMyKoalaUpAgain(AWKWARD_ID)).resolves.toEqual({ id: AWKWARD_ID })
    expect(post).toHaveBeenCalledWith(`/instances/${AWKWARD_SEGMENT}/setup-again`)
  })
})
