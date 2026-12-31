import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { heardChange, useSocketEvent } from '../../platform'
import { PROJECT_PEOPLE_CHANGED } from '../../projects'
import { joinKeys, leaveShare, listProjectsOn } from '../api'
import { launcherChoice, type LauncherTile } from '../lib/launcher'
import type { SharedThing } from '../types'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Button, ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function Tile({ tile }: { tile: LauncherTile }) {
  const client = useQueryClient()
  const leave = useMutation({
    mutationFn: ({ instanceId, thing }: { instanceId: string; thing: SharedThing }) => leaveShare(instanceId, thing),
    onSuccess: () => client.invalidateQueries({ queryKey: joinKeys.projectsOn() }),
  })
  const leaves = tile.leaves
  return (
    <li className="list-none">
      <Card>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-100">{tile.name}</span>
          <span data-testid="shared-kind" className="text-xs text-slate-400">{tile.kind === 'app' ? 'App' : 'Project'}</span>
          {tile.closed && <p className="text-xs text-amber-300">{tile.closed}</p>}
          <div className="mt-1.5 flex items-center gap-2">
            {tile.href && <ButtonLink small look="primary" href={tile.href} label={`Open ${tile.name}`}>Open</ButtonLink>}
            {leaves && <Button small disabled={leave.isPending} onClick={() => leave.mutate({ instanceId: tile.instanceId, thing: leaves })} label={`Leave ${tile.name}`}>Leave</Button>}
          </div>
          {leave.isError && <p role="alert" className="text-xs text-rose-300">{tile.name} could not be left: {errorMessage(leave.error)}</p>}
        </div>
      </Card>
    </li>
  )
}

export function Launcher({ refused = false, goStraight = false, headed = true }: { refused?: boolean; goStraight?: boolean; headed?: boolean }) {
  const client = useQueryClient()
  const shared = useQuery({ queryKey: joinKeys.projectsOn(), queryFn: listProjectsOn })
  useSocketEvent(PROJECT_PEOPLE_CHANGED, () => heardChange(client, { queryKey: joinKeys.projectsOn() }))
  const sendsOn = goStraight && !refused
  const choice = shared.data ? launcherChoice(shared.data, { ownKoala: !sendsOn }) : undefined
  const going = choice && 'go' in choice ? choice.go : undefined
  useEffect(() => {
    if (going) window.location.assign(going)
  }, [going])
  const turnedAway = refused && <p role="status" className="text-sm text-amber-300">That Koala did not let you in: you are not on any of its projects.</p>
  const unread = unreadOf({ 'list of what is shared with you': shared })
  const said = <>{turnedAway}{unread && <ReadFailed unread={unread} />}</>
  if (!choice) return said
  if ('go' in choice) {
    const only = [...shared.data!.projects, ...shared.data!.apps][0]!
    return <p role="status" className="text-sm text-slate-300">Opening {only.name}…</p>
  }
  if (choice.list.length === 0) return said
  return (
    <section className="space-y-3" data-testid="projects-on">
      {said}
      {headed && <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Shared with you</h2>}
      <p className="text-xs text-slate-400">The owner of each Koala sees when, and from which device and address, you sign in to it. Each sign-in stays visible to them for a year, also after you leave.</p>
      {choice.list.map((group) => (
        <div key={group.ownerEmail} role="group" aria-label={`${group.ownerEmail}'s Koala`} className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-300">{group.ownerEmail}&apos;s Koala</span>
            {group.offlineSince && <span data-testid="koala-offline" className="text-xs text-amber-300">Offline since {when(group.offlineSince)}</span>}
          </div>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {group.tiles.map((tile) => <Tile key={tile.key} tile={tile} />)}
          </ul>
        </div>
      ))}
    </section>
  )
}
