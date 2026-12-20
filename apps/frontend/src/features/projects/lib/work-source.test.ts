import { describe, expect, it } from 'vitest'
import { localWorkSourceFor, projectWorkSource, type WorkPower } from './work-source'

const POWERS: WorkPower[] = ['change-work', 'change-files', 'run-work', 'delete-work', 'threads', 'story-code', 'see-owners-records', 'answer-runs', 'decide-tasks']

const held = (source: ReturnType<typeof projectWorkSource>) => POWERS.filter((power) => source.can(power))

describe('the work a project\'s page offers', () => {
  it('offers someone whose role holds work its board\'s runs and order, and nothing else of the owner\'s', () => {
    expect(held(projectWorkSource(localWorkSourceFor(false), { can: ['see', 'work'] }))).toEqual(['change-work', 'run-work'])
  })

  it('offers someone whose role does not hold work nothing to do on the board', () => {
    expect(held(projectWorkSource(localWorkSourceFor(false), { can: ['see', 'message'] }))).toEqual([])
    expect(held(projectWorkSource(localWorkSourceFor(false), undefined))).toEqual([])
  })

  it('leaves the owner everything', () => {
    expect(held(projectWorkSource(localWorkSourceFor(true), { can: ['see'] }))).toEqual(POWERS)
  })
})
