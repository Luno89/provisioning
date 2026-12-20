import { describe, it, expect, vi } from 'vitest'
import { unreadOf, type Read } from './unread'

const read = (over: Partial<Read>): Read => ({ data: undefined, isError: false, error: null, refetch: vi.fn(async () => undefined), ...over })

describe('what a page could not read', () => {
  it('is nothing while every read answered or is still being read', () => {
    expect(unreadOf({ trees: read({ data: [] }), projects: read({}) })).toBeUndefined()
  })

  it('is nothing for a read that failed again while what it read before is still shown', () => {
    expect(unreadOf({ projects: read({ data: [{ id: 'p1' }], isError: true, error: new Error('down') }) })).toBeUndefined()
  })

  it('names the first read that failed with nothing to show, and trying again asks every failed read again', () => {
    const trees = read({ isError: true, error: new Error('trees down') })
    const projects = read({ isError: true, error: new Error('projects down') })
    const leaves = read({ data: [] })
    const unread = unreadOf({ stories: leaves, trees, projects })
    expect(unread?.what).toBe('trees')
    expect(unread?.error).toEqual(new Error('trees down'))
    unread?.retry()
    expect(trees.refetch).toHaveBeenCalledOnce()
    expect(projects.refetch).toHaveBeenCalledOnce()
    expect(leaves.refetch).not.toHaveBeenCalled()
  })
})
