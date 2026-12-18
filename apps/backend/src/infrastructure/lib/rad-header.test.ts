import { describe, expect, it } from 'vitest';
import { MINICPM5_2B, QWEN3_8_27B_IQR_V4, radHeaderBytes } from '../testing/rad-files.js';
import { RAD_HEADER_BYTES, radConfigOf, radLayoutOf, type RadLayout } from './rad-header.js';

const configIn = (file: string, bytes: Uint8Array) => {
  const layout = radLayoutOf(file, bytes.slice(0, RAD_HEADER_BYTES)) as RadLayout;
  return radConfigOf(file, layout, bytes.slice(layout.tablesStart, layout.tablesEnd));
};

describe('a .rad file\'s header', () => {
  it('names where its string blob and metadata table lie, whichever comes first', () => {
    const bytes = QWEN3_8_27B_IQR_V4.headers['qwen3.8-27b-iq4r-v4.rad']!;
    const layout = radLayoutOf('qwen3.8-27b-iq4r-v4.rad', bytes.slice(0, RAD_HEADER_BYTES));
    expect(layout).toMatchObject({ tablesStart: RAD_HEADER_BYTES, tablesEnd: bytes.length });
  });

  it('gives back the model\'s Hugging Face config, nested, with numbers and lists as config.json has them', () => {
    const config = configIn('minicpm5-2b-iq8r.rad', MINICPM5_2B.headers['minicpm5-2b-iq8r.rad']!);
    expect(config).toMatchObject({
      architectures: 'LlamaForCausalLM', num_hidden_layers: 42, num_key_value_heads: 2, head_dim: 128, max_position_embeddings: 131072,
      eos_token_id: [1, 130073], rms_norm_eps: 9.9999999999999995e-07, generation: { top_p: 0.94999999999999996 },
      draft: { num_hidden_layers: 5, layer_types: ['full_attention', 'full_attention', 'full_attention', 'full_attention', 'full_attention'] },
    });
    expect(config).not.toHaveProperty('n_layers');
  });

  it('reads a hybrid model\'s layer types from its text config', () => {
    const config = configIn('qwen3.8-27b-iq2r-v4.rad', QWEN3_8_27B_IQR_V4.headers['qwen3.8-27b-iq2r-v4.rad']!);
    expect(config).toMatchObject({ text_config: { num_key_value_heads: 4, rope_parameters: { mrope_section: [11, 11, 10] } } });
    expect((config.text_config as { layer_types: string[] }).layer_types.filter((type) => type === 'full_attention')).toHaveLength(16);
  });

  it('refuses a file that is not a .rad file, and one in a format the pinned Radiance does not read', () => {
    expect(radLayoutOf('model.gguf', radHeaderBytes({ magic: 'GGUF', config: {} }).slice(0, RAD_HEADER_BYTES))).toEqual({ problem: 'model.gguf is not a .rad file: it does not start with RAD1' });
    expect(radLayoutOf('old.rad', radHeaderBytes({ version: 1, config: {} }).slice(0, RAD_HEADER_BYTES))).toEqual({ problem: 'old.rad is .rad format 1, and Radiance 2.10.1 reads only format 2: pick a file converted for it' });
  });

  it('refuses a header too short to hold its own layout', () => {
    expect(radLayoutOf('cut.rad', radHeaderBytes({ config: {} }).slice(0, 100))).toEqual({ problem: 'cut.rad is cut short: its header is 100 bytes, not 248' });
  });
});
