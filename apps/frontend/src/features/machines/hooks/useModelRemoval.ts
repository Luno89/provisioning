import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { localAgentKeys, removeMachineModel, type MachineDownloadedModel } from '../api'

export type KeptModel = Pick<MachineDownloadedModel, 'cache' | 'folder'>

export const keptModelKey = (model: KeptModel): string => `${model.cache}/${model.folder}`

export interface ModelRemoval {
  asking: string | null
  failed: string | null
  pending: boolean
  ask: (model: KeptModel) => void
  keep: () => void
  remove: (model: KeptModel) => void
}

export function useModelRemoval(deviceId: string): ModelRemoval {
  const queries = useQueryClient()
  const [asking, setAsking] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const removal = useMutation({
    mutationFn: ({ cache, folder }: KeptModel) => removeMachineModel(deviceId, cache, folder),
    onSuccess: () => {
      setAsking(null)
      setFailed(null)
      return queries.invalidateQueries({ queryKey: localAgentKeys.models(deviceId) })
    },
    onError: (err) => {
      setAsking(null)
      setFailed(errorMessage(err) || 'Could not remove the model.')
    },
  })
  return {
    asking,
    failed,
    pending: removal.isPending,
    ask: (model) => { setFailed(null); setAsking(keptModelKey(model)) },
    keep: () => setAsking(null),
    remove: (model) => removal.mutate({ cache: model.cache, folder: model.folder }),
  }
}
