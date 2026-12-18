import { describe, expect, it } from 'vitest';
import { generationTokensOf } from './served-tokens.js';

const METRICS = [
  '# HELP vllm:generation_tokens_total Number of generation tokens processed.',
  '# TYPE vllm:generation_tokens_total counter',
  'vllm:generation_tokens_total{model_name="StillDeadcode/minicpm5-2b-iq8r",engine="0"} 37',
  'vllm:generation_tokens_total{model_name="other",engine="1"} 5',
  'vllm:prompt_tokens_total{model_name="StillDeadcode/minicpm5-2b-iq8r",engine="0"} 900',
  'radiance:prefill_tokens_total{model_name="StillDeadcode/minicpm5-2b-iq8r",engine="0"} 900',
].join('\n');

describe('the tokens a model server says it generated, from its Prometheus metrics', () => {
  it('adds up vllm:generation_tokens_total over every model and engine, and nothing else', () => {
    expect(generationTokensOf(METRICS)).toBe(42);
  });

  it('is none before the server has generated anything', () => {
    expect(generationTokensOf('# HELP vllm:generation_tokens_total Number of generation tokens processed.\n')).toBe(0);
  });
});
