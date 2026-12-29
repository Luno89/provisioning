import type { EngineTask } from '../../engine'
import type { ProjectMembers } from '../api/people'
import type { TypingIn } from '../api/presence'
import { ago } from './home-summary'
import type { Leaf } from './leaf-types'

export interface PersonHere {
  personId: string
  email: string
  role: string
}

export type PersonAway = PersonHere & { last: string }

export function hereAndNot({ owner, members }: ProjectMembers, now?: number): { here: PersonHere[]; away: PersonAway[] } {
  const people = [{ ...owner, role: 'Owner' }, ...members.map((member) => ({ ...member, role: member.role ?? 'A role this project no longer keeps' }))]
  const here: PersonHere[] = []
  const away: PersonAway[] = []
  for (const { personId, email, role, here: isHere, lastHereAt } of people) {
    if (isHere) here.push({ personId, email, role })
    else away.push({ personId, email, role, last: lastHereAt ? `last here ${ago(lastHereAt, now)}` : 'not seen here yet' })
  }
  return { here, away }
}

export function koalaAtWork(leaves: readonly Pick<Leaf, 'id' | 'title' | 'status'>[], tasks: readonly Pick<EngineTask, 'leafId' | 'status'>[] | undefined): string {
  const running = leaves.filter((leaf) => leaf.status === 'running')
  const [story] = running
  if (!story) return 'not working on anything'
  const its = (tasks ?? []).filter((task) => task.leafId === story.id && task.status !== 'dropped')
  const at = Math.min(its.filter((task) => task.status === 'done').length + 1, its.length)
  const more = running.length - 1
  return `working “${story.title}”${its.length ? `, task ${at} of ${its.length}` : ''}${more ? ` and ${more} more ${more === 1 ? 'story' : 'stories'}` : ''}`
}

export function typingSaid(typing: readonly TypingIn[]): string | undefined {
  const [first, second, ...rest] = typing.map((one) => one.email)
  if (!first) return undefined
  if (!second) return `${first} is typing…`
  return rest.length ? `${first}, ${second} and ${rest.length} more are typing…` : `${first} and ${second} are typing…`
}
