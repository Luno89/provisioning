import { describe, expect, it } from 'vitest'
import { GENERAL, placeIdOfTree, projectAtFrom, projectPath, roomOf, scopeOfPlace, storyRoom, tabsFor } from './project-place'

const trees = [
  { id: 't-shop', name: 'Shop', projectIds: ['p-shop'] },
  { id: 't-paper', name: 'Paper' },
]
const projects = [{ id: 'p-shop', name: 'Shop' }, { id: 'p-bare', name: 'Bare' }]

describe('where a project is', () => {
  it('is addressed by the project\'s id, and a plan that has no project by its own', () => {
    expect(placeIdOfTree(trees[0]!)).toBe('p-shop')
    expect(placeIdOfTree(trees[1]!)).toBe('t-paper')
  })

  it('finds the plan and the project behind an address, and nothing behind one it does not know', () => {
    expect(scopeOfPlace('p-shop', trees, projects)).toEqual({ treeId: 't-shop' })
    expect(scopeOfPlace('p-bare', trees, projects)).toEqual({ projectId: 'p-bare' })
    expect(scopeOfPlace('t-paper', trees, projects)).toEqual({ treeId: 't-paper' })
    expect(scopeOfPlace('gone', trees, projects)).toBeUndefined()
  })

  it('writes one address shape: the project, then a room of its talk, a place on its board, or a tab', () => {
    expect(projectPath({ id: 'p 1', tab: 'talk' })).toBe('/projects/p%201')
    expect(projectPath({ id: 'p1', tab: 'talk', room: GENERAL })).toBe('/projects/p1')
    expect(projectPath({ id: 'p1', tab: 'talk', room: 'story-l1' })).toBe('/projects/p1/talk/story-l1')
    expect(projectPath({ id: 'p1', tab: 'board' })).toBe('/projects/p1/board')
    expect(projectPath({ id: 'p1', tab: 'board', branchId: 'b1' })).toBe('/projects/p1/board/b1')
    expect(projectPath({ id: 'p1', tab: 'board', branchId: 'b1', leafId: 'l1' })).toBe('/projects/p1/board/b1/l1')
    expect(projectPath({ id: 'p1', tab: 'people' })).toBe('/projects/p1/people')
  })

  it('reads an address back, opening the talk when no tab is named and refusing a tab that does not exist', () => {
    expect(projectAtFrom({ projectId: 'p1' })).toEqual({ id: 'p1', tab: 'talk' })
    expect(projectAtFrom({ projectId: 'p1', room: 'story-l1' })).toEqual({ id: 'p1', tab: 'talk', room: 'story-l1' })
    expect(projectAtFrom({ projectId: 'p1', branchId: 'b1', leafId: 'l1' })).toEqual({ id: 'p1', tab: 'board', branchId: 'b1', leafId: 'l1' })
    expect(projectAtFrom({ projectId: 'p1', tab: 'files' })).toEqual({ id: 'p1', tab: 'files' })
    expect(projectAtFrom({ projectId: 'p1', tab: 'designs' })).toBeUndefined()
  })
})

describe('a project\'s tabs', () => {
  it('are six for the owner and four for someone invited, and People is one of them for both', () => {
    expect(tabsFor(true).map((tab) => tab.label)).toEqual(['Talk', 'Board', 'Releases', 'Files', 'People', 'Settings'])
    expect(tabsFor(false).map((tab) => tab.label)).toEqual(['Talk', 'Board', 'Files', 'People'])
  })
})

describe('a room\'s name in an address', () => {
  it('is general for the room for everyone, a story\'s or an epic\'s chat by its id, and any other chat by its own', () => {
    expect(roomOf(undefined)).toEqual({ kind: 'general' })
    expect(roomOf(GENERAL)).toEqual({ kind: 'general' })
    expect(roomOf(storyRoom('l1'))).toEqual({ kind: 'story', leafId: 'l1' })
    expect(roomOf('feature-b1')).toEqual({ kind: 'feature', branchId: 'b1' })
    expect(roomOf('3f0c')).toEqual({ kind: 'chat', id: '3f0c' })
  })
})
