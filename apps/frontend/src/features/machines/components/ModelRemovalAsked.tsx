import { bytes } from '../../monitoring'
import ConfirmDelete from '../../../shared/components/ConfirmDelete'
import type { LocalAgentDevice, MachineDownloadedModel } from '../api'
import { keptModelKey, type ModelRemoval } from '../hooks/useModelRemoval'

export function ModelRemovalAsked({ device, model, removal }: { device: Pick<LocalAgentDevice, 'name'>; model: MachineDownloadedModel; removal: ModelRemoval }) {
  if (removal.asking !== keptModelKey(model)) return null
  return (
    <ConfirmDelete
      prompt={`Remove ${model.folder} (${bytes(model.sizeBytes)}) from ${device.name}'s ${model.cache}? If you deploy this model again later, Koala will download it again.`}
      confirmLabel="Remove model"
      pending={removal.pending}
      onConfirm={() => removal.remove(model)}
      onCancel={removal.keep}
    />
  )
}
