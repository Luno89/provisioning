import { describe, expect, it } from 'vitest'
import { ACTION_SAID, madeDefault, newRole, ownTouches, roleHeld, toggled } from './project-roles'
import { GRANTABLE_PROJECT_ACTIONS, type ProjectRole } from '../api/people'

const COLLABORATOR: ProjectRole = { id: 'collaborator', name: 'Collaborator', actions: ['message', 'ask', 'work', 'see-builds'], default: true }
const VIEWER: ProjectRole = { id: 'viewer', name: 'Viewer', actions: ['message'] }

describe('a project\'s roles, as the owner edits them', () => {
  it('says what each action lets someone do', () => {
    expect(Object.keys(ACTION_SAID)).toEqual([...GRANTABLE_PROJECT_ACTIONS])
  })

  it('gives a new role an id no other role has, and nothing it may do yet', () => {
    expect(newRole([COLLABORATOR])).toEqual({ id: 'role-2', name: '', actions: [] })
    expect(newRole([COLLABORATOR, { ...VIEWER, id: 'role-3' }]).id).toBe('role-4')
  })

  it('turns an action on or off, kept in the order the server names them', () => {
    expect(toggled(VIEWER, 'build').actions).toEqual(['message', 'build'])
    expect(toggled({ ...VIEWER, actions: ['build'] }, 'ask').actions).toEqual(['ask', 'build'])
    expect(toggled(VIEWER, 'message').actions).toEqual([])
  })

  it('makes one role the default and no other', () => {
    expect(madeDefault([COLLABORATOR, VIEWER], 'viewer')).toEqual([{ id: 'collaborator', name: 'Collaborator', actions: COLLABORATOR.actions }, { ...VIEWER, default: true }])
  })

  it('says what a person holds beyond their role and what is taken from it, and nothing when neither', () => {
    expect(ownTouches({ plus: ['see-env', 'build'], minus: ['ask'] })).toBe('also: See its environment, Build it · not: Ask Koala in it')
    expect(ownTouches({ as: 'viewer' })).toBeUndefined()
  })

  it('names the role a person holds: the one they were given, else the default', () => {
    expect(roleHeld([COLLABORATOR, VIEWER], {})).toBe(COLLABORATOR)
    expect(roleHeld([COLLABORATOR, VIEWER], { as: 'viewer' })).toBe(VIEWER)
    expect(roleHeld([COLLABORATOR, VIEWER], { as: 'gone' })).toBeUndefined()
  })
})
