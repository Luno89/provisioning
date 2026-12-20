import { describe, expect, it, vi } from 'vitest'
vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'delete'))
import { getInvitation, joinProject, leaveShare, listProjectsOn } from './api'
import { api } from '../../api/client'
import { answeringApi } from '../../test/answering-api'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../test/awkward-id'

const ANSWERED = { answered: 'by root' }
const { get, post, delete: del } = answeringApi(api, ANSWERED)

describe('joining a project at root, asked about by an invite code whatever it carries', () => {
  it('reads the invite the code names, and hands back what root said of it', async () => {
    expect(await getInvitation(AWKWARD_ID)).toBe(ANSWERED)
    expect(get).toHaveBeenCalledWith(`/people/invitation/${AWKWARD_SEGMENT}`)
  })

  it('joins with the code in the body, never the address, and hands back the project root names', async () => {
    expect(await joinProject(AWKWARD_ID)).toBe(ANSWERED)
    expect(post).toHaveBeenCalledWith('/people/join', { code: AWKWARD_ID })
  })

  it('lists the projects the person is on as root lists them', async () => {
    expect(await listProjectsOn()).toBe(ANSWERED)
    expect(get).toHaveBeenCalledWith('/people/projects')
  })

  it('leaves a project or an app by the Koala and the thing it names, whatever their ids carry', async () => {
    expect(await leaveShare(AWKWARD_ID, { kind: 'project', id: AWKWARD_ID })).toBeUndefined()
    expect(del).toHaveBeenLastCalledWith(`/people/projects/${AWKWARD_SEGMENT}/${AWKWARD_SEGMENT}`)
    expect(await leaveShare(AWKWARD_ID, { kind: 'app', id: AWKWARD_ID })).toBeUndefined()
    expect(del).toHaveBeenLastCalledWith(`/people/apps/${AWKWARD_SEGMENT}/${AWKWARD_SEGMENT}`)
  })
})
