import { useQuery, useQueryClient } from '@tanstack/react-query'
import { heardChange, useSocketEvent } from '../../platform'
import { listProjectMembers, peopleKeys, PROJECT_PEOPLE_CHANGED } from '../api/people'
import { HERE_CHANGED } from '../api/presence'

export function useProjectMembers(projectId: string) {
  const client = useQueryClient()
  const key = peopleKeys.members(projectId)
  const changed = () => heardChange(client, { queryKey: key })
  useSocketEvent(PROJECT_PEOPLE_CHANGED, changed)
  useSocketEvent<{ projectId: string }>(HERE_CHANGED, (said) => (said.projectId === projectId ? changed() : undefined))
  return useQuery({ queryKey: key, queryFn: () => listProjectMembers(projectId) })
}
