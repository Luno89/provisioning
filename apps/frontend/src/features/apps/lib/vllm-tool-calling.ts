import type { ToolCallParserChoice, ToolCallParserPick } from '../../models'

export type ToolCalling =
  | { enabled: false }
  | {
      enabled: true
      parser: string
      sourceLabel: string
      fromModel?: string
      availableParsers?: ToolCallParserChoice[]
      cached?: boolean
      hfRevision?: string
    }
  | {
      enabled: true
      problem: string
      availableParsers?: ToolCallParserChoice[]
    }
  | { enabled: true; waiting: string }

export interface ChosenFromModel {
  pick?: ToolCallParserPick | undefined
  error?: string | undefined
}

export function toolCallingOf(model: string, enabled: boolean, picked: string, chosen: ChosenFromModel): ToolCalling {
  if (!enabled) return { enabled: false }
  const availableParsers = chosen.pick?.availableParsers
  const resolved = chosen.pick && 'parser' in chosen.pick ? chosen.pick : undefined
  const fromModel = resolved ? `Chosen ${resolved.sourceLabel}: ${resolved.parser}` : undefined
  if (picked) {
    return {
      enabled: true,
      parser: picked,
      sourceLabel: 'you picked',
      ...(fromModel ? { fromModel } : {}),
      ...(availableParsers ? { availableParsers } : {}),
      ...(resolved ? { cached: resolved.cached, hfRevision: resolved.hfRevision } : {}),
    }
  }
  if (resolved) {
    return {
      enabled: true,
      parser: resolved.parser,
      sourceLabel: resolved.sourceLabel,
      fromModel: fromModel!,
      availableParsers: resolved.availableParsers,
      cached: resolved.cached,
      hfRevision: resolved.hfRevision,
    }
  }
  if (chosen.pick && chosen.pick.source === 'ask') {
    return {
      enabled: true,
      problem: chosen.pick.problem,
      availableParsers: chosen.pick.availableParsers,
    }
  }
  if (chosen.error) return { enabled: true, problem: chosen.error }
  if (!model.trim()) return { enabled: true, problem: 'Type the model, so Koala can look up its tool call parser' }
  return { enabled: true, waiting: `Koala is checking ${model.trim()}'s card and chat template to choose its parser` }
}

export const toolCallingBlocks = (calling: ToolCalling): boolean => 'problem' in calling || 'waiting' in calling
