import { describe, expect, it } from 'vitest'
import { parseHash } from '../../platform'
import { AWKWARD_ID, AWKWARD_SEGMENT } from '../../../test/awkward-id'
import { goSaid, hashOf } from './opens'

describe('where a line of Needs you leads', () => {
  it('opens a chat, a plan, a story, a project, an app or a machine by its id, whatever the id carries', () => {
    expect(hashOf({ kind: 'chat', id: AWKWARD_ID })).toBe(`#/chat/${AWKWARD_SEGMENT}`)
    expect(hashOf({ kind: 'plan', id: AWKWARD_ID })).toBe(`#/projects/${AWKWARD_SEGMENT}`)
    expect(parseHash(hashOf({ kind: 'story', treeId: 't1', branchId: AWKWARD_ID, leafId: 'l1' }))).toEqual({ view: 'projects', path: ['t1', 'board', AWKWARD_ID, 'l1'] })
    expect(parseHash(hashOf({ kind: 'project', id: AWKWARD_ID }))).toEqual({ view: 'projects', path: [AWKWARD_ID] })
    expect(hashOf({ kind: 'app', id: AWKWARD_ID })).toBe(`#/apps/${AWKWARD_SEGMENT}`)
    expect(hashOf({ kind: 'machine', id: AWKWARD_ID, tab: 'details' })).toBe(`#/machines/${AWKWARD_SEGMENT}/details`)
  })

  it('opens the room a message is in', () => {
    expect(hashOf({ kind: 'room', projectId: 'p1', room: 'general' })).toBe('#/projects/p1')
    expect(parseHash(hashOf({ kind: 'room', projectId: 'p1', room: AWKWARD_ID }))).toEqual({ view: 'projects', path: ['p1', 'talk', AWKWARD_ID] })
    expect(goSaid({ kind: 'room', projectId: 'p1', room: 'general' })).toBe('Open the room')
  })

  it('opens the tab the line is about', () => {
    expect(hashOf({ kind: 'project', id: 'p1', tab: 'releases' })).toBe('#/projects/p1/releases')
    expect(hashOf({ kind: 'app', id: 'a1', tab: 'people' })).toBe('#/apps/a1/people')
  })

  it('opens Koala\'s own health, Agents and Everything that ran on their pages', () => {
    expect(hashOf({ kind: 'settings', section: 'koala' })).toBe('#/settings/koala')
    expect(hashOf({ kind: 'agents' })).toBe('#/agents')
    expect(hashOf({ kind: 'activity' })).toBe('#/activity')
  })

  it('says on its button where it leads', () => {
    expect(goSaid({ kind: 'chat', id: 'c1' })).toBe('Open the chat')
    expect(goSaid({ kind: 'plan', id: 't1' })).toBe('Open the plan')
    expect(goSaid({ kind: 'story', treeId: 't1', branchId: 'b1', leafId: 'l1' })).toBe('Open the story')
    expect(goSaid({ kind: 'project', id: 'p1' })).toBe('Open the project')
    expect(goSaid({ kind: 'project', id: 'p1', tab: 'releases' })).toBe('Open its releases')
    expect(goSaid({ kind: 'app', id: 'a1' })).toBe('Open the app')
    expect(goSaid({ kind: 'app', id: 'a1', tab: 'people' })).toBe('Open its people')
    expect(goSaid({ kind: 'machine', id: 'm1', tab: 'details' })).toBe('Open its machine')
    expect(goSaid({ kind: 'settings', section: 'koala' })).toBe('See Koala\'s health')
    expect(goSaid({ kind: 'agents' })).toBe('Open Agents')
    expect(goSaid({ kind: 'activity' })).toBe('See what ran')
  })
})
