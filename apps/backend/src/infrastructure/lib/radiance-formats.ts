import { recordAt, type JsonRecord } from '../../platform/lib/json-shapes.js';
import { RADIANCE_VERSION } from './model-images.js';

const RETIRED_METHODS: Readonly<Record<string, string>> = {
  mxfp4: 'MXFP4',
  mxfp8: 'MXFP8',
  paroquant: 'ParoQuant',
  paroquant_mxfp4: 'ParoQuant MXFP4',
  paroquant_m2xfp4: 'ParoQuant M2XFP4',
  m2xfp4: 'M2XFP4',
};

function retiredFormOf(quantization: JsonRecord): string | undefined {
  const method = typeof quantization.quant_method === 'string' ? quantization.quant_method.toLowerCase() : undefined;
  if (!method) return undefined;
  const retired = RETIRED_METHODS[method];
  if (retired) return retired;
  if (method === 'fp8') return Array.isArray(quantization.weight_block_size) && quantization.scale_fmt !== 'ue8m0' ? 'block FP8' : undefined;
  if (method === 'quark') {
    const weight = recordAt(recordAt(quantization.global_quant_config).weight);
    return weight.dtype === 'fp4' ? 'MXFP4' : undefined;
  }
  return undefined;
}

export function radianceFormatRefusal(model: string, config: JsonRecord): string | undefined {
  const quantization = config.quantization_config;
  if (!quantization || typeof quantization !== 'object' || Array.isArray(quantization)) return undefined;
  const retired = retiredFormOf(quantization as JsonRecord);
  return retired
    ? `Radiance cannot serve ${model}: its weights are stored as ${retired}, which Radiance ${RADIANCE_VERSION} refuses at startup. Pick the model's unquantised (BF16) checkpoint.`
    : undefined;
}
