import type { ModelKind, SamplingConfig } from '@koala/harness-types';
import { resolveSampling } from './pack-sampling.js';
import { applyOverrides } from '../lib/tunables.js';

export type TurnKind = 'conversation' | 'tool-turn';

export interface ModelRequestSpec {
  turn: TurnKind;
  kind?: ModelKind | undefined;
  messages: unknown;
  tools?: unknown;
  stream: boolean;
  maxTokens: number;
  reasoningEffort?: string | undefined;
  model?: string | undefined;
  think?: boolean | undefined;
  extra?: Record<string, unknown> | undefined;
  sampling?: SamplingConfig | undefined;
}

export interface BuiltModelRequest {
  body: Record<string, unknown>;
  unsupported: string[];
}

export function buildModelRequest(spec: ModelRequestSpec): BuiltModelRequest {
  const sampled = resolveSampling(spec.sampling, spec.turn, spec.kind);
  const base: Record<string, unknown> = {
    ...sampled.body,
    max_tokens: spec.maxTokens,
    ...(spec.reasoningEffort ? { reasoning_effort: spec.reasoningEffort } : {}),
    ...(spec.model ? { model: spec.model } : {}),
  };

  const { body, unsupported } = applyOverrides(
    base,
    spec.think === undefined ? {} : { think: spec.think },
    spec.kind,
  );
  const allUnsupported = [...new Set([...sampled.unsupported, ...unsupported])];

  return {
    body: {
      ...body,
      messages: spec.messages,
      ...(spec.tools ? { tools: spec.tools } : {}),
      stream: spec.stream,
      ...(spec.extra ?? {}),
    },
    unsupported: allUnsupported,
  };
}
