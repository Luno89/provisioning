import { describe, expect, it } from 'vitest'
import { hereAndNot, koalaAtWork, typingSaid } from './here'
import type { EngineTask } from '../../engine'

const task = (id: string, status: EngineTask['status'], leafId = 'l1') => ({ id, status, leafId })
const running = (id: string, title: string) => ({ id, title, status: 'running' as const })

describe('who is here now and who is not', () => {
  it('puts the owner first and says of whoever is not here when they last were', () => {
    const members = {
      owner: { personId: 'ann', email: 'ann@example.com', lastHereAt: '2026-12-28T09:00:00.000Z' },
      members: [
        { personId: 'bo', email: 'bo@example.com', joinedAt: 't', role: 'Reviewer', here: true as const },
        { personId: 'cy', email: 'cy@example.com', joinedAt: 't' },
      ],
    }
    expect(hereAndNot(members, Date.parse('2026-12-29T09:00:00.000Z'))).toEqual({
      here: [{ personId: 'bo', email: 'bo@example.com', role: 'Reviewer' }],
      away: [
        { personId: 'ann', email: 'ann@example.com', role: 'Owner', last: 'last here 1d ago' },
        { personId: 'cy', email: 'cy@example.com', role: 'A role this project no longer keeps', last: 'not seen here yet' },
      ],
    })
  })
})

describe('what Koala is at in a project', () => {
  it('is the story being worked and which of its tasks, counting none that was dropped', () => {
    const tasks = [task('a', 'done'), task('b', 'done'), task('c', 'running'), task('d', 'accepted'), task('e', 'accepted'), task('f', 'dropped'), task('g', 'done', 'l2')]
    expect(koalaAtWork([running('l1', 'Delivery slip layout'), { id: 'l2', title: 'Later', status: 'pending' }], tasks)).toBe('working “Delivery slip layout”, task 3 of 5')
    expect(koalaAtWork([running('l1', 'Delivery slip layout')], [task('a', 'done')])).toBe('working “Delivery slip layout”, task 1 of 1')
  })

  it('names the story alone where its tasks are not shown, says how many more are being worked, and says when nothing is', () => {
    expect(koalaAtWork([running('l1', 'Slips')], undefined)).toBe('working “Slips”')
    expect(koalaAtWork([running('l1', 'Slips'), running('l2', 'Footer')], undefined)).toBe('working “Slips” and 1 more story')
    expect(koalaAtWork([running('l1', 'Slips'), running('l2', 'Footer'), running('l3', 'Colours')], undefined)).toBe('working “Slips” and 2 more stories')
    expect(koalaAtWork([], [])).toBe('not working on anything')
  })
})

describe('the line that says who is typing', () => {
  const by = (...emails: string[]) => emails.map((email) => ({ conversationId: 'c1', personId: email, email }))

  it('names one, two, or two and how many more, and is nothing when nobody is', () => {
    expect(typingSaid(by('sam@x'))).toBe('sam@x is typing…')
    expect(typingSaid(by('sam@x', 'lee@x'))).toBe('sam@x and lee@x are typing…')
    expect(typingSaid(by('sam@x', 'lee@x', 'kim@x'))).toBe('sam@x, lee@x and 1 more are typing…')
    expect(typingSaid([])).toBeUndefined()
  })
})
