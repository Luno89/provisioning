import { epicRoom, projectHash, storyRoom } from './project-place'

export interface ChatPlace {
  kind?: string | undefined
  treeId?: string | undefined
  projectId?: string | undefined
  leafId?: string | undefined
  branchId?: string | undefined
}

export function itemChatAddress(conversation: ChatPlace, leaves: readonly { id: string; branchId: string }[]): string | undefined {
  const id = conversation.projectId ?? conversation.treeId
  if (conversation.kind !== 'item' || !id) return undefined
  if (conversation.leafId) {
    return leaves.some((entry) => entry.id === conversation.leafId) ? projectHash({ id, tab: 'talk', room: storyRoom(conversation.leafId) }) : undefined
  }
  return conversation.branchId ? projectHash({ id, tab: 'talk', room: epicRoom(conversation.branchId) }) : undefined
}
