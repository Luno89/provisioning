import { errorMessage } from '../../../api/client'
import { useToolCallParserPick, type ToolCallParserScope } from '../../models'
import { toolCallingOf, type ToolCalling } from '../lib/vllm-tool-calling'

export interface VllmToolCallingState {
  calling: ToolCalling
  lookAgain: () => void
  refreshing: boolean
  canLookAgain: boolean
}

export function useVllmToolCalling(
  model: string,
  enabled: boolean,
  picked: string,
  hfToken: string,
  scope?: ToolCallParserScope,
): VllmToolCallingState {
  const chosen = useToolCallParserPick(model, hfToken, enabled, scope)
  const calling = toolCallingOf(model, enabled, picked, {
    pick: chosen.data,
    error: chosen.error ? errorMessage(chosen.error) : undefined,
  })
  return {
    calling,
    lookAgain: chosen.lookAgain,
    refreshing: chosen.refreshing,
    canLookAgain: enabled && model.trim().length > 0,
  }
}
