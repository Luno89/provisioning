import type { KoalaStanding, SharedThing, SharedWithYou } from '../types'
import { openProjectUrl } from './open-project'

export interface LauncherTile {
  key: string
  kind: 'project' | 'app'
  name: string
  instanceId: string
  leaves?: SharedThing
  href?: string
  closed?: string
}

export interface LauncherGroup {
  ownerEmail: string
  offlineSince?: string
  tiles: LauncherTile[]
}

export type LauncherChoice = { go: string } | { list: LauncherGroup[] }

const OFFLINE = 'The owner\'s Koala is offline; it opens when it is back.'
const NO_ADDRESS = 'This app has no address yet; it opens once its owner exposes it.'

const reach = (standing: KoalaStanding, href: string | undefined, unaddressed: string): Pick<LauncherTile, 'href' | 'closed'> => {
  if (!standing.open) return { closed: OFFLINE }
  return href ? { href } : { closed: unaddressed }
}

export function launcherGroups(shared: SharedWithYou): LauncherGroup[] {
  const groups = new Map<string, LauncherGroup>()
  const groupOf = (thing: { instanceId: string; ownerEmail: string } & KoalaStanding): LauncherGroup => {
    const held = groups.get(thing.instanceId)
    if (held) return held
    const made: LauncherGroup = { ownerEmail: thing.ownerEmail, ...(!thing.open && thing.offlineSince ? { offlineSince: thing.offlineSince } : {}), tiles: [] }
    groups.set(thing.instanceId, made)
    return made
  }
  for (const project of shared.projects) {
    groupOf(project).tiles.push({ key: `project:${project.instanceId}:${project.projectId}`, kind: 'project', name: project.name, instanceId: project.instanceId, leaves: { kind: 'project', id: project.projectId }, ...reach(project, openProjectUrl(project.projectId), NO_ADDRESS) })
  }
  for (const app of shared.apps) {
    groupOf(app).tiles.push({ key: `app:${app.instanceId}:${app.app}`, kind: 'app', name: app.name, instanceId: app.instanceId, ...(app.projectId ? {} : { leaves: { kind: 'app' as const, id: app.app } }), ...reach(app, app.address, NO_ADDRESS) })
  }
  return [...groups.values()]
}

export function launcherChoice(shared: SharedWithYou, person: { ownKoala: boolean }): LauncherChoice {
  const groups = launcherGroups(shared)
  const tiles = groups.flatMap((group) => group.tiles)
  const only = tiles.length === 1 ? tiles[0] : undefined
  return !person.ownKoala && only?.href ? { go: only.href } : { list: groups }
}
