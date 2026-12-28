import type { SamplingConfig } from '@koala/harness-types';
import type { TurnKind } from './model-request.js';
import { tunable } from '../lib/tunables.js';

export interface ResolvedSampling {
  body: Record<string, unknown>;
  unsupported: string[];
}

export function resolveSampling(
  sampling: SamplingConfig | undefined,
  turn: TurnKind,
  kind: string | undefined,
): ResolvedSampling {
  if (!sampling) return { body: {}, unsupported: [] };
  const all: Record<string, unknown> = {
    ...(turn === 'tool-turn' ? sampling.toolTurn : sampling.conversation),
    ...(kind ? sampling.byEngine?.[kind] ?? {} : {}),
  };

  const out: Record<string, unknown> = {};
  const templateVars: Record<string, unknown> = {};
  const unsupported: string[] = [];
  for (const [key, value] of Object.entries(all)) {
    const knob = tunable(key);
    if (knob?.engine && knob.engine !== kind) {
      unsupported.push(key);
      continue;
    }
    if (knob?.placement === 'loop') continue;
    if (knob?.placement === 'template_vars') {
      templateVars[knob.field ?? knob.key] = value;
      continue;
    }
    out[key] = value;
  }
  if (Object.keys(templateVars).length) out.template_vars = templateVars;
  return { body: out, unsupported };
}
