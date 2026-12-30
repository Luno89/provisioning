import { describe, expect, it } from 'vitest'
import { choiceAt, designAt, designsIn, newestOf, standsSaid } from './designs'
import type { ProjectDesign } from '../api/designs'

const version = (number: number, at: string) => ({ number, by: 'Koala', at, pages: ['Sign in'] })
const design: ProjectDesign = {
  id: 'd1', title: 'Portal', conversationId: 'c1', room: 'c1', roomTitle: 'Portal talk', stands: 'waiting', createdAt: '2026-12-28T09:00:00Z', updatedAt: '2026-12-28T11:00:00Z',
  options: [
    { id: 'o1', name: 'Green', versions: [version(1, '2026-12-28T09:00:00Z'), version(2, '2026-12-28T11:00:00Z')] },
    { id: 'o2', name: 'White', versions: [version(1, '2026-12-28T09:00:00Z')] },
  ],
}

describe('a design as the pages show it', () => {
  it('opens each option at its newest version', () => {
    expect(newestOf(design.options[0]!)).toMatchObject({ number: 2 })
    expect(choiceAt(design, 'o1')).toEqual({ optionId: 'o1', version: 2 })
  })

  it('stands in the talk where its newest version was shown', () => {
    expect(designAt(design)).toBe('2026-12-28T11:00:00Z')
  })

  it('says whether it waits, who approved which option, or that its story is over', () => {
    expect(standsSaid(design)).toBe('Design to choose')
    expect(standsSaid({ ...design, options: design.options.slice(0, 1) })).toBe('Design waits for a yes')
    expect(standsSaid({ ...design, stands: 'approved', approval: { optionId: 'o2', version: 1, by: 'bo@example.com', at: 't', canTakeBack: false } })).toBe('Design approved by bo@example.com')
    expect(standsSaid({ ...design, stands: 'approved', approval: { optionId: 'o2', version: 1, by: 'You', at: 't', canTakeBack: true } })).toBe('Design approved by you')
    expect(standsSaid({ ...design, stands: 'set-aside' })).toBe('Its story is over, so nothing is built to it')
  })

  it('belongs to the room it was shown in and to its story\'s own room', () => {
    const forStory = { ...design, id: 'd2', room: 'general', story: { id: 'l1', title: 'Portal', status: 'pending' } }
    expect(designsIn([design, forStory], 'c1')).toEqual([design])
    expect(designsIn([design, forStory], 'story-l1')).toEqual([forStory])
    expect(designsIn([design, forStory], 'general')).toEqual([forStory])
  })
})
