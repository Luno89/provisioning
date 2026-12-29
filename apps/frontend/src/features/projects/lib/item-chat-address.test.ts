import { describe, it, expect } from 'vitest'
import { itemChatAddress } from './item-chat-address'

describe('where a chat about a story or an epic opens', () => {
  const leaves = [{ id: 'l1', branchId: 'b1' }]

  it('opens a story\'s chat as its room in its project\'s talk, and an epic\'s as the epic\'s room', () => {
    expect(itemChatAddress({ kind: 'item', treeId: 't1', projectId: 'p1', leafId: 'l1' }, leaves)).toBe('#/projects/p1/talk/story-l1')
    expect(itemChatAddress({ kind: 'item', treeId: 't1', projectId: 'p1', branchId: 'b2' }, leaves)).toBe('#/projects/p1/talk/feature-b2')
  })

  it('opens the room under the plan\'s own address when the plan has no project', () => {
    expect(itemChatAddress({ kind: 'item', treeId: 't1', leafId: 'l1' }, leaves)).toBe('#/projects/t1/talk/story-l1')
  })

  it('leaves any other chat, and a story no longer there, to the chat page', () => {
    expect(itemChatAddress({ treeId: 't1' }, leaves)).toBeUndefined()
    expect(itemChatAddress({ kind: 'channel', treeId: 't1' }, leaves)).toBeUndefined()
    expect(itemChatAddress({ kind: 'item', treeId: 't1', leafId: 'gone' }, leaves)).toBeUndefined()
  })
})
