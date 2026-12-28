import { useQuery } from '@tanstack/react-query'
import { ChatSurface } from '../../../engine'
import type { StoryAddress } from '../../../engine'
import KoalaLoading from '../../../../shared/components/KoalaLoading.js'
import { getProjectChannel, projectChannelKeys } from '../../api/project-channel.js'
import { nothingRead, unreadOf } from '../../../../shared/lib/unread.js'
import ReadFailed from '../../../../shared/components/ReadFailed.js'

export function ProjectChannel({ projectId, onOpenTree, onOpenStory }: {
  projectId: string
  onOpenStory?: ((story: StoryAddress) => void) | undefined
  onOpenTree?: ((treeId: string) => void) | undefined
}) {
  const opened = useQuery({ queryKey: projectChannelKeys.of(projectId), queryFn: () => getProjectChannel(projectId) })
  if (opened.isLoading) return <KoalaLoading label="Opening the channel…" />
  const unread = unreadOf({ channel: opened })
  if (nothingRead(unread)) return <ReadFailed unread={unread} className="p-4" />
  if (!opened.data) return <KoalaLoading label="Opening the channel…" />
  const { channel } = opened.data
  return (
    <div className="flex flex-col h-full min-h-0" data-testid="project-channel">
      {unread && <ReadFailed unread={unread} className="px-4 py-2" />}
      <div className="flex-1 min-h-0">
        <ChatSurface key={channel.id} conversationId={channel.id} binding={{ projectId }} hideSidebar channel onOpenTree={onOpenTree} onOpenStory={onOpenStory} />
      </div>
    </div>
  )
}

export default ProjectChannel
