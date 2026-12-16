import { describe, expect, it } from 'vitest';
import { radianceFormatRefusal } from './radiance-formats.js';
import { LLAMA_3_2_3B_INSTRUCT, QWEN3_8_27B_MXFP4 } from '../testing/hugging-face-models.js';

const refusalOf = (quantization: Record<string, unknown>) => radianceFormatRefusal('org/model', { num_hidden_layers: 2, quantization_config: quantization });

describe('the weights Radiance refuses to serve, told before anything is downloaded', () => {
  it('takes an unquantised checkpoint', () => {
    expect(radianceFormatRefusal(LLAMA_3_2_3B_INSTRUCT.repo, LLAMA_3_2_3B_INSTRUCT.config)).toBeUndefined();
  });

  it('refuses an MXFP4 trunk, naming it and what to pick instead', () => {
    expect(radianceFormatRefusal(QWEN3_8_27B_MXFP4.repo, QWEN3_8_27B_MXFP4.config)).toBe('Radiance cannot serve amd/Qwen3.8-27B-Quark-AWQ-MXFP4: its weights are stored as MXFP4, which Radiance 2.10.0 refuses at startup. Pick the model\'s unquantised (BF16) checkpoint.');
    expect(refusalOf({ quant_method: 'mxfp4' })).toContain('stored as MXFP4,');
  });

  it('refuses block FP8, M2XFP4, ParoQuant and MXFP8 checkpoints', () => {
    expect(refusalOf({ quant_method: 'fp8', weight_block_size: [128, 128] })).toContain('stored as block FP8,');
    expect(refusalOf({ quant_method: 'paroquant_m2xfp4' })).toContain('stored as ParoQuant M2XFP4,');
    expect(refusalOf({ quant_method: 'paroquant_mxfp4' })).toContain('stored as ParoQuant MXFP4,');
    expect(refusalOf({ quant_method: 'paroquant' })).toContain('stored as ParoQuant,');
    expect(refusalOf({ quant_method: 'mxfp8' })).toContain('stored as MXFP8,');
  });

  it('leaves the forms Radiance imports to Radiance', () => {
    expect(refusalOf({ quant_method: 'gptq', checkpoint_format: 'gptq' })).toBeUndefined();
    expect(refusalOf({ quant_method: 'fp8', weight_block_size: [128, 128], scale_fmt: 'ue8m0' })).toBeUndefined();
  });
});
