import { describe, expect, it } from 'vitest'
import type { ToolCallParserPick } from '../../models'
import { toolCallingOf } from './vllm-tool-calling'

const CHOICES = [
  { parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' },
  { parser: 'mistral', label: 'Mistral' },
]

const resolvedPick = (over: Partial<Extract<ToolCallParserPick, { parser: string }>> = {}): Extract<ToolCallParserPick, { parser: string }> => ({
  parser: 'hermes',
  source: 'template',
  sourceLabel: 'from its chat template',
  image: 'vllm/vllm-openai:v0.32.0',
  hfRevision: 'main',
  checkedAt: '2026-12-16T15:00:00.000Z',
  cached: false,
  availableParsers: CHOICES,
  ...over,
})

describe('what the person sees about vLLM\'s tool calling', () => {
  it('shows the parser Koala resolved and which source decided it (card, template, or name)', () => {
    expect(toolCallingOf('org/card-model', true, '', {
      pick: resolvedPick({ source: 'card', sourceLabel: 'from the model\'s card', hfRevision: 'abc123', cached: true }),
    })).toEqual({
      enabled: true,
      parser: 'hermes',
      sourceLabel: 'from the model\'s card',
      fromModel: 'Chosen from the model\'s card: hermes',
      availableParsers: CHOICES,
      cached: true,
      hfRevision: 'abc123',
    })

    expect(toolCallingOf('Qwen/Qwen3-8B', true, '', {
      pick: resolvedPick(),
    })).toEqual({
      enabled: true,
      parser: 'hermes',
      sourceLabel: 'from its chat template',
      fromModel: 'Chosen from its chat template: hermes',
      availableParsers: CHOICES,
      cached: false,
      hfRevision: 'main',
    })

    expect(toolCallingOf('mistralai/Small', true, '', {
      pick: resolvedPick({ parser: 'mistral', source: 'name', sourceLabel: 'from its name' }),
    })).toEqual({
      enabled: true,
      parser: 'mistral',
      sourceLabel: 'from its name',
      fromModel: 'Chosen from its name: mistral',
      availableParsers: CHOICES,
      cached: false,
      hfRevision: 'main',
    })
  })

  it('takes the parser the person picked over the resolved one and labels it "you picked"', () => {
    expect(toolCallingOf('Qwen/Qwen3-8B', true, 'mistral', {
      pick: resolvedPick(),
    })).toEqual({
      enabled: true,
      parser: 'mistral',
      sourceLabel: 'you picked',
      fromModel: 'Chosen from its chat template: hermes',
      availableParsers: CHOICES,
      cached: false,
      hfRevision: 'main',
    })

    expect(toolCallingOf('someone/their-own-model', true, 'mistral', {
      pick: { source: 'ask', problem: 'pick one', image: 'vllm/vllm-openai:v0.32.0', availableParsers: CHOICES },
    })).toEqual({
      enabled: true,
      parser: 'mistral',
      sourceLabel: 'you picked',
      availableParsers: CHOICES,
    })
  })

  it('says why Koala could not choose one and carries the image\'s available parsers', () => {
    expect(toolCallingOf('someone/their-own-model', true, '', {
      pick: {
        source: 'ask',
        problem: 'its chat template has no tool call format Koala knows',
        image: 'vllm/vllm-openai:v0.32.0',
        availableParsers: CHOICES,
      },
    })).toEqual({
      enabled: true,
      problem: 'its chat template has no tool call format Koala knows',
      availableParsers: CHOICES,
    })
    expect(toolCallingOf('a/down', true, '', { error: 'Hugging Face did not answer' })).toEqual({ enabled: true, problem: 'Hugging Face did not answer' })
  })

  it('waits while Koala checks Hugging Face, and asks for a model when none is typed', () => {
    expect(toolCallingOf('a/reading', true, '', {})).toEqual({ enabled: true, waiting: 'Koala is checking a/reading\'s card and chat template to choose its parser' })
    expect(toolCallingOf('  ', true, '', {})).toEqual({ enabled: true, problem: 'Type the model, so Koala can look up its tool call parser' })
  })

  it('is off when the person turned it off', () => {
    expect(toolCallingOf('Qwen/Qwen3-8B', false, 'hermes', {
      pick: {
        parser: 'hermes',
        source: 'template',
        sourceLabel: 'from its chat template',
        image: 'vllm/vllm-openai:v0.32.0',
        hfRevision: 'main',
        checkedAt: '2026-12-16T15:00:00.000Z',
        cached: false,
        availableParsers: CHOICES,
      },
    })).toEqual({ enabled: false })
  })
})
