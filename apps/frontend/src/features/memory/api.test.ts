import { describe, expect, it, vi } from 'vitest'
vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'put', 'delete'))
import { approveMemory, deleteMemory, promoteMemory, updateMemory } from './api'
import { api } from '../../api/client'
import { answeringApi } from '../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../test/awkward-id'

const { put, delete: del } = answeringApi(api)

describe('a memory, asked about by an id whatever it carries', () => {
  it('changes, approves, promotes and removes the memory it names', async () => {
    await updateMemory(AWKWARD_ID, { text: 't' })
    await approveMemory(AWKWARD_ID)
    await promoteMemory(AWKWARD_ID, { scope: 's' })
    await deleteMemory(AWKWARD_ID)
    expect(put).toHaveBeenCalledWith(`/memories/${AWKWARD_SEGMENT}`, { text: 't' })
    expect(put).toHaveBeenCalledWith(`/memories/${AWKWARD_SEGMENT}/approve`, {})
    expect(put).toHaveBeenCalledWith(`/memories/${AWKWARD_SEGMENT}/promote`, { scope: 's' })
    expect(del).toHaveBeenCalledWith(`/memories/${AWKWARD_SEGMENT}`)
  })
})
