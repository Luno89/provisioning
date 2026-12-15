import { vi } from 'vitest'
import type { ToolCallParserPick } from '../features/models'

export const TOOL_CALL_PARSERS = [
  { parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' },
  { parser: 'mistral', label: 'Mistral' },
  { parser: 'pythonic', label: 'Pythonic (Llama 3.2 small, ToolACE)' },
]

export const PICKS: Record<string, ToolCallParserPick> = {
  'Qwen/Qwen2.5-0.5B-Instruct': { parser: 'hermes', from: 'template' },
  'Qwen/Qwen3-8B': { parser: 'hermes', from: 'template' },
  'mistralai/Mistral-7B-Instruct-v0.3': { parser: 'mistral', from: 'template' },
  'someone/their-own-model': { problem: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off' },
}

export const modelServerHooks = () => ({
  useTabbyImageTags: vi.fn(() => ({ options: [], loading: false })),
  useToolCallParsers: vi.fn(() => ({ data: TOOL_CALL_PARSERS, isError: false })),
  useToolCallParserPick: vi.fn((model: string) => ({ data: PICKS[model], isFetching: false, error: null })),
})
