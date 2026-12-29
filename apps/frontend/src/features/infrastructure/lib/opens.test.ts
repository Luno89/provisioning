import { describe, expect, it } from 'vitest'
import { parseHash } from '../../platform'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'
import { hashFor } from './opens'

describe('where a running or failed piece of work opens', () => {
  it('opens a chat, a tree or a project by its id, whatever the id carries', () => {
    expect(hashFor({ kind: 'chat', id: AWKWARD_ID })).toBe(`#/chat/${AWKWARD_SEGMENT}`)
    expect(hashFor({ kind: 'tree', id: AWKWARD_ID })).toBe(`#/projects/tree/${AWKWARD_SEGMENT}`)
    expect(parseHash(hashFor({ kind: 'project', id: AWKWARD_ID }))).toEqual({ view: 'projects', path: ['project', AWKWARD_ID] })
  })

  it('opens the checks on Agents, and work with no page of its own on Everything that ran', () => {
    expect(hashFor({ kind: 'checks', id: 'b1' })).toBe('#/agents')
    expect(hashFor({ kind: 'temporal' })).toBe('#/activity')
  })
})
