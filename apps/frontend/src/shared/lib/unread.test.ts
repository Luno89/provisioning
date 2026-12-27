import { describe, it, expect, vi } from 'vitest'
import { firstUnread, nothingRead, unreadOf, unreadOfEach, type Read } from './unread'

const read = (over: Partial<Read>): Read => ({ data: undefined, isError: false, error: null, dataUpdatedAt: 0, refetch: vi.fn(async () => undefined), ...over })

describe('what a page could not read', () => {
  it('is nothing while every read answered or is still being read', () => {
    expect(unreadOf({ trees: read({ data: [] }), projects: read({}) })).toBeUndefined()
  })

  it('is a read that failed again while what it read before is still shown, with when that was read', () => {
    const readAt = Date.UTC(2026, 11, 27, 10, 42)
    const projects = read({ data: [{ id: 'p1' }], isError: true, error: new Error('down'), dataUpdatedAt: readAt })
    const unread = unreadOf({ trees: read({ data: [] }), projects })
    expect(unread).toMatchObject({ what: 'projects', error: new Error('down'), since: new Date(readAt) })
    expect(nothingRead(unread)).toBe(false)
    unread?.retry()
    expect(projects.refetch).toHaveBeenCalledOnce()
  })

  it('names a read with nothing to show before one whose last answer is still shown, and trying again asks both again', () => {
    const stale = read({ data: [], isError: true, error: new Error('machines down'), dataUpdatedAt: 1 })
    const never = read({ isError: true, error: new Error('models down') })
    const unread = unreadOf({ machines: stale, models: never })
    expect(unread?.what).toBe('models')
    expect(unread?.since).toBeUndefined()
    expect(nothingRead(unread)).toBe(true)
    unread?.retry()
    expect(stale.refetch).toHaveBeenCalledOnce()
    expect(never.refetch).toHaveBeenCalledOnce()
  })

  it('found in several places is the first with nothing to show, or else the first whose last answer is still shown', () => {
    const stale = unreadOf({ machines: read({ data: [], isError: true, dataUpdatedAt: 1 }) })
    const never = unreadOf({ models: read({ isError: true }) })
    expect(firstUnread(undefined, stale, never)).toBe(never)
    expect(firstUnread(undefined, stale)).toBe(stale)
    expect(firstUnread(undefined, undefined)).toBeUndefined()
    expect(nothingRead(undefined)).toBe(false)
  })

  it('names reads of one kind together, and trying again asks every one of them that failed again', () => {
    const first = read({ data: { state: 'none' } })
    const second = read({ isError: true, error: new Error('t2 down') })
    const third = read({ isError: true, error: new Error('t3 down') })
    expect(unreadOfEach('trees\' runs', [first])).toBeUndefined()
    const unread = unreadOfEach('trees\' runs', [first, second, third])
    expect(unread?.what).toBe('trees\' runs')
    expect(unread?.error).toEqual(new Error('t2 down'))
    unread?.retry()
    expect(second.refetch).toHaveBeenCalledOnce()
    expect(third.refetch).toHaveBeenCalledOnce()
    expect(first.refetch).not.toHaveBeenCalled()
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
