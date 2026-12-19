import { describe, expect, it, vi } from 'vitest'
vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'get', 'put', 'delete'))
import { getPersonRemoval, removePerson, setOwnInviteAccounts } from './api'
import { api } from '../../api/client'
import { answeringApi } from '../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../test/awkward-id'

const { get, put, delete: del } = answeringApi(api)

describe('a person, asked about by an id whatever it carries', () => {
  it('sets the invites, reads the removal of and removes the person it names', async () => {
    await setOwnInviteAccounts(AWKWARD_ID, 3)
    await getPersonRemoval(AWKWARD_ID)
    await removePerson(AWKWARD_ID, 'yes')
    expect(put).toHaveBeenCalledWith(`/admin/people/${AWKWARD_SEGMENT}/project-invites`, { accounts: 3 })
    expect(get).toHaveBeenCalledWith(`/admin/people/${AWKWARD_SEGMENT}/removal`)
    expect(del).toHaveBeenCalledWith(`/admin/people/${AWKWARD_SEGMENT}`, { data: { confirm: 'yes' } })
  })
})
