import { vi } from 'vitest'
import type { ToolCallParserChoice, ToolCallParserPick } from '../features/models'

export const TOOL_CALL_PARSERS: ToolCallParserChoice[] = [
  { parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' },
  { parser: 'mistral', label: 'Mistral' },
  { parser: 'pythonic', label: 'Pythonic (Llama 3.2 small, ToolACE)' },
]

export const TABBY_TOOL_FORMATS: ToolCallParserChoice[] = [
  { parser: 'mistral', label: 'Mistral' },
  { parser: 'qwen3_coder', label: 'Qwen 3.5, 3.6' },
]

const IMAGE = 'vllm/vllm-openai:v0.32.0'

export const PICKS: Record<string, ToolCallParserPick> = {
  'Qwen/Qwen2.5-0.5B-Instruct': {
    parser: 'hermes',
    source: 'template',
    sourceLabel: 'from its chat template',
    image: IMAGE,
    hfRevision: 'main',
    checkedAt: '2026-12-16T15:00:00.000Z',
    cached: false,
    availableParsers: TOOL_CALL_PARSERS,
  },
  'Qwen/Qwen3-8B': {
    parser: 'hermes',
    source: 'card',
    sourceLabel: 'from the model\'s card',
    image: IMAGE,
    hfRevision: 'abc1234',
    checkedAt: '2026-12-16T15:00:00.000Z',
    cached: true,
    availableParsers: TOOL_CALL_PARSERS,
  },
  'mistralai/Mistral-7B-Instruct-v0.3': {
    parser: 'mistral',
    source: 'template',
    sourceLabel: 'from its chat template',
    image: IMAGE,
    hfRevision: 'main',
    checkedAt: '2026-12-16T15:00:00.000Z',
    cached: false,
    availableParsers: TOOL_CALL_PARSERS,
  },
  'someone/their-own-model': {
    source: 'ask',
    problem: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off',
    image: IMAGE,
    availableParsers: TOOL_CALL_PARSERS,
  },
}

export const modelServerHooks = () => ({
  useTabbyImageTags: vi.fn(() => ({ options: [], loading: false })),
  useToolCallParsers: vi.fn((scope?: { appType?: string }) => ({
    data: scope?.appType === 'tabbyapi' ? TABBY_TOOL_FORMATS : TOOL_CALL_PARSERS,
    isError: false,
  })),
  useToolCallParserPick: vi.fn((model: string) => ({
    data: PICKS[model],
    isFetching: false,
    error: null,
    lookAgain: vi.fn(),
    refreshing: false,
  })),
})
