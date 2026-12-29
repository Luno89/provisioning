import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChatSurface, chatPackKeys, createChatConversation, listChatConversations, type ConversationBinding, type StoryAddress } from '../../../engine'
import { Button } from '../../../../shared/components/Button'
import { Card } from '../../../../shared/components/Card'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { firstUnread, nothingRead, unreadOf } from '../../../../shared/lib/unread'
import { errorMessage } from '../../../../api/client'
import { getProjectRooms, projectRoomKeys, startProjectChat } from '../../api/project-channel'
import { makeTreeProject } from '../../api/grove'
import { canOn } from '../../../platform'
import { useProjectWork } from '../../hooks/useProjectWork'
import { useTalk } from '../../hooks/useTalk'
import { useProjectDesigns } from '../../hooks/useDesigns'
import { designsIn, standsSaid } from '../../lib/designs'
import type { ProjectDesign } from '../../api/designs'
import { State } from '../../../../shared/components/State'
import { KeptFromTalk } from './KeptFromTalk'
import { SearchTalk } from './SearchTalk'
import { UnreadCount } from './UnreadCount'
import { STATE_DOT, STATE_LABEL, CANCELLED_DOT, stateFor, type Leaf } from '../../lib/leaf-types'
import { GENERAL, epicRoom, roomOf, storyRoom } from '../../lib/project-place'
import { useWorkSource } from '../../lib/work-source'
import type { Branch } from '../../types/grove'
import { byRank } from '../Board/board'
import { ItemChat } from '../Board/ItemChat'
import Reading from '../Reading'
import { ProjectChannel } from '../Workspace/ProjectChannel'
import { ProjectMembers } from '../People/ProjectMembers'

const roomButton = (on: boolean) => `flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] cursor-pointer max-lg:w-auto max-lg:shrink-0 max-lg:whitespace-nowrap ${on ? 'bg-[var(--bark-700)] text-white' : 'text-slate-300 hover:bg-[var(--bark-800)]'}`
const heading = 'px-2 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 max-lg:hidden'

interface EpicRooms { epic: Branch; stories: Leaf[] }

function epicsOf(treeIds: readonly string[], branches: readonly Branch[], leaves: readonly Leaf[]): EpicRooms[] {
  return branches
    .filter((branch) => branch.treeId !== undefined && treeIds.includes(branch.treeId))
    .sort(byRank)
    .map((epic) => ({ epic, stories: leaves.filter((leaf) => leaf.branchId === epic.id).sort(byRank) }))
}

function RoomHead({ title, about, state, design, onBoard, onSearch }: { title: string; about?: string | undefined; state?: string | undefined; design: ProjectDesign | undefined; onBoard?: (() => void) | undefined; onSearch: (() => void) | undefined }) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--bark-700)] px-3 py-2" data-testid="room-head">
      <h2 className="min-w-0 break-words text-sm font-semibold text-slate-100">{title}</h2>
      {about && <span className="text-xs text-slate-400">{about}</span>}
      {state && <span className="text-xs text-slate-300" data-testid="room-state">{state}</span>}
      {design && <State tone={design.stands === 'approved' ? 'good' : 'warn'} testId="room-design">{standsSaid(design)}</State>}
      <span className="ml-auto flex items-center gap-2">
        {onBoard && <Button small onClick={onBoard}>Open on the board</Button>}
        {onSearch && <Button small label="Search this project’s talk" onClick={onSearch}>Search</Button>}
      </span>
    </header>
  )
}

export function ProjectTalk({ treeId, projectId, room, onRoom, onBoard }: {
  treeId?: string | undefined
  projectId?: string | undefined
  room?: string | undefined
  onRoom: (room: string) => void
  onBoard: (place?: { branchId: string; leafId?: string | undefined }) => void
}) {
  const client = useQueryClient()
  const source = useWorkSource()
  const { tree, project, projectTrees, branches, leaves, reading, unread: workUnread } = useProjectWork({ treeId, projectId })
  const starts = project ? canOn(project, 'ask') : source.can('threads')
  const rooms = useQuery({ queryKey: projectRoomKeys.of(project?.id ?? ''), queryFn: () => getProjectRooms(project!.id), enabled: Boolean(project), refetchInterval: 15_000 })
  const plansChats = useQuery({ queryKey: chatPackKeys.conversations(), queryFn: listChatConversations, enabled: !project && Boolean(tree) && starts, refetchInterval: 15_000 })
  const chats = project
    ? rooms.data?.chats
    : plansChats.data?.filter((chat) => chat.kind === undefined && chat.treeId === tree?.id).map((chat) => ({ id: chat.id, title: chat.title }))
  const epics = useMemo(() => epicsOf(projectTrees.map((entry) => entry.id), branches, leaves), [projectTrees, branches, leaves])
  const binding: ConversationBinding | undefined = tree ? { treeId: tree.id } : project ? { projectId: project.id } : undefined
  const begin = useMutation({
    mutationFn: () => (project ? startProjectChat(project.id) : createChatConversation('New chat', binding)),
    onSuccess: (made) => {
      void client.invalidateQueries({ queryKey: chatPackKeys.conversations() })
      if (project) void client.invalidateQueries({ queryKey: projectRoomKeys.of(project.id) })
      onRoom(made.id)
    },
  })
  const becomes = useMutation({
    mutationFn: (id: string) => makeTreeProject(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['trees'] })
      void client.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  const [searching, setSearching] = useState(false)
  const onSearch = project ? () => setSearching(true) : undefined
  const talk = useTalk()
  const counts = talk.of(project?.id)
  const countOf = (one: string) => <UnreadCount counted={counts?.rooms.find((entry) => entry.room === one)} className="ml-auto" />

  const shown = useProjectDesigns(project?.id)

  const unread = firstUnread(workUnread, project ? talk.unread : undefined, shown.unread, unreadOf(project ? { rooms } : { chats: plansChats }))
  if (nothingRead(workUnread)) return <ReadFailed unread={workUnread} className="p-4" />
  if (reading) return <Reading label="Opening its rooms…" className="p-4" />
  if (!tree && !project) return <p className="p-4 text-[13px] text-slate-400">There is nothing here: it may have been deleted.</p>

  const at = roomOf(room)
  const current = at.kind === 'general' ? GENERAL : room!
  const design = designsIn(shown.designs, current).find((held) => held.stands !== 'set-aside')
  const openStory = (story: StoryAddress) => onRoom(storyRoom(story.leafId))
  const storysEpic = at.kind === 'story' ? epics.find((entry) => entry.stories.some((leaf) => leaf.id === at.leafId)) : undefined
  const story = at.kind === 'story' ? storysEpic?.stories.find((leaf) => leaf.id === at.leafId) : undefined
  const epic = at.kind === 'feature' ? epics.find((entry) => entry.epic.id === at.branchId) : undefined
  const chat = at.kind === 'chat' ? chats?.find((entry) => entry.id === at.id) : undefined
  const storyState = story ? stateFor(story, leaves) : undefined
  const done = epics.flatMap((entry) => entry.stories)
  const counted = { total: done.length, verified: done.filter((leaf) => stateFor(leaf, leaves) === 'verified').length, running: done.filter((leaf) => leaf.status === 'running').length }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row" data-testid="project-talk">
      <nav aria-label="Rooms" className="flex shrink-0 gap-1 overflow-x-auto rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)] p-2 lg:w-60 lg:flex-col lg:gap-0 lg:overflow-y-auto lg:overflow-x-hidden">
        {project && (
          <>
            <p className={heading}>Everyone</p>
            <button type="button" aria-current={current === GENERAL ? 'page' : undefined} onClick={() => onRoom(GENERAL)} className={roomButton(current === GENERAL)}># general{countOf(GENERAL)}</button>
          </>
        )}
        {epics.map(({ epic: branch, stories }) => (
          <div key={branch.id} className="contents" data-testid="epic-rooms">
            <button type="button" aria-current={current === epicRoom(branch.id) ? 'page' : undefined} onClick={() => onRoom(epicRoom(branch.id))} className={`${roomButton(current === epicRoom(branch.id))} mt-2 text-[11px] font-semibold uppercase tracking-wider !text-slate-400 max-lg:mt-0`}>
              {branch.title}{countOf(epicRoom(branch.id))}
            </button>
            {stories.map((leaf) => {
              const state = stateFor(leaf, leaves)
              return (
                <button key={leaf.id} type="button" aria-current={current === storyRoom(leaf.id) ? 'page' : undefined} onClick={() => onRoom(storyRoom(leaf.id))} className={roomButton(current === storyRoom(leaf.id))}>
                  <span className={`h-2 w-2 shrink-0 rounded-full ${state ? STATE_DOT[state] : CANCELLED_DOT}`} title={state ? STATE_LABEL[state] : 'Cancelled'} aria-hidden="true" />
                  <span className="truncate">{leaf.title}</span>
                  {countOf(storyRoom(leaf.id))}
                </button>
              )
            })}
          </div>
        ))}
        {(starts || (chats?.length ?? 0) > 0) && <p className={heading}>Other chats</p>}
        {chats?.map((entry) => (
          <button key={entry.id} type="button" aria-current={current === entry.id ? 'page' : undefined} onClick={() => onRoom(entry.id)} className={roomButton(current === entry.id)}>
            <span className="truncate">{entry.title}</span>
            {countOf(entry.id)}
          </button>
        ))}
        {starts && binding && (
          <button type="button" onClick={() => begin.mutate()} disabled={begin.isPending} className={`${roomButton(false)} !text-slate-400 disabled:opacity-50`}>+ New chat</button>
        )}
        {begin.isError && <p role="alert" className="px-2 py-1 text-[11px] text-rose-300">{errorMessage(begin.error)}</p>}
      </nav>

      <section className="flex min-h-[24rem] min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)]" aria-label="Room">
        {unread && <ReadFailed unread={unread} className="px-3 py-2" />}
        {project && searching && <SearchTalk projectId={project.id} onRoom={onRoom} onClose={() => setSearching(false)} />}
        {at.kind === 'general' && project && (
          <>
            <RoomHead title="# general" about="Everyone on this project" design={design} onSearch={onSearch} />
            <div className="min-h-0 flex-1"><ProjectChannel projectId={project.id} onOpenStory={openStory} /></div>
          </>
        )}
        {at.kind === 'general' && !project && (
          <div className="space-y-3 p-4 text-[13px] text-slate-400" data-testid="no-general">
            <p>This plan is yours alone: it has no project and no room for everyone. {starts ? 'Start a chat with Koala about it under Other chats.' : ''}</p>
            {starts && tree && (
              <>
                <p>Make it a project to bring people in: it gets a room for everyone and its own People, and keeps its plan and chats.</p>
                <Button onClick={() => becomes.mutate(tree.id)} disabled={becomes.isPending}>Make this a project</Button>
                {becomes.isError && <p role="alert" className="text-rose-300">{errorMessage(becomes.error)}</p>}
              </>
            )}
          </div>
        )}
        {at.kind === 'story' && story && (
          <>
            <RoomHead title={story.title} about={storysEpic ? storysEpic.epic.title : ''} state={storyState ? STATE_LABEL[storyState] : 'Cancelled'} design={design} onBoard={() => onBoard({ branchId: story.branchId, leafId: story.id })} onSearch={onSearch} />
            <div className="min-h-0 flex-1">
              <ItemChat key={story.id} kind="story" id={story.id} intro={<p className="text-[12px]">Ask Koala about &ldquo;{story.title}&rdquo;.</p>} onOpenStory={openStory} />
            </div>
          </>
        )}
        {at.kind === 'story' && !story && <p className="p-4 text-[13px] text-slate-400">This story is no longer on the board.</p>}
        {at.kind === 'feature' && epic && (
          <>
            <RoomHead title={epic.epic.title} about={`${epic.stories.length} ${epic.stories.length === 1 ? 'story' : 'stories'}`} design={design} onBoard={() => onBoard({ branchId: epic.epic.id })} onSearch={onSearch} />
            <div className="min-h-0 flex-1">
              <ItemChat key={epic.epic.id} kind="feature" id={epic.epic.id} intro={<p className="text-[12px]">Ask Koala about the epic &ldquo;{epic.epic.title}&rdquo;.</p>} onOpenStory={openStory} />
            </div>
          </>
        )}
        {at.kind === 'feature' && !epic && <p className="p-4 text-[13px] text-slate-400">This epic is no longer on the board.</p>}
        {at.kind === 'chat' && chat && (
          <>
            <RoomHead title={chat.title} design={design} onSearch={onSearch} />
            <div className="min-h-0 flex-1">
              <ChatSurface key={chat.id} conversationId={chat.id} binding={starts ? binding : project ? { projectId: project.id } : undefined} hideSidebar pinned onOpenStory={openStory} />
            </div>
          </>
        )}
        {at.kind === 'chat' && !chat && chats && <p className="p-4 text-[13px] text-slate-400">This chat is not one of the rooms here: it may have been deleted.</p>}
        {at.kind === 'chat' && !chat && !chats && !unread && <Reading label="Opening the chat…" className="p-4" />}
      </section>

      <aside className="hidden w-64 shrink-0 flex-col gap-3 overflow-y-auto lg:flex" aria-label="About this project">
        {project && (
          <Card title="People">
            <ProjectMembers projectId={project.id} />
          </Card>
        )}
        <Card title="The work">
          <p className="text-[13px] text-slate-300" data-testid="talk-work">
            {counted.total === 0 ? 'No work is planned yet.' : `${counted.total} ${counted.total === 1 ? 'story' : 'stories'} · ${counted.verified} verified · ${counted.running} running`}
          </p>
          <div className="mt-2"><Button small onClick={() => onBoard()}>Open the board</Button></div>
        </Card>
        {project && <KeptFromTalk projectId={project.id} onRoom={onRoom} />}
      </aside>
    </div>
  )
}

export default ProjectTalk
