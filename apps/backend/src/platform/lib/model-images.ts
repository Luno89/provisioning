export const VLLM_VERSION = 'v0.32.0';

export const VLLM_IMAGE = 'vllm/vllm-openai:v0.32.0@sha256:befccf0e7e4089aa23926bb6f887a85c0d46c2a99e6de5c5ffdf5cb7957c5b34';

export const VLLM_ROCM_IMAGE = 'vllm/vllm-openai-rocm:v0.32.0@sha256:14f6a575e1fb0a580b0f633c09e06f648709d60405b85f6a7ff3f80d49f39905';

export const TABBYAPI_IMAGE = 'ghcr.io/theroyallab/tabbyapi@sha256:6c21534292cc4d1393ab3e39e843f7949d01ddadeea051984db09367e328d1d7';

export const RADIANCE_VERSION = '2.10.0';

export const RADIANCE_IMAGE = 'stilldeadcode/radiance:2.10.0@sha256:b2faff5c248335e575bbbec60327ccfa6848bce42ab2f016a3abe58795acfa44';

export const VLLM_PINNED_TOOL_PARSERS: readonly string[] = ["hermes","qwen3_json","granite4","qwen3_coder","qwen3_xml","step3p5","mimo","seed_oss","llama3_json","llama4_json","llama4_pythonic","pythonic","mistral","granite","granite-20b-fc","internlm","jamba","xlam","deepseek_v3","deepseek_v31","deepseek_v32","deepseek_v4","deepseek_v41","openai","kimi_k2","kimi_k3","k2_horizon","hunyuan_a13b","hy_v3","hy_v4","cohere_command3","cohere_command4","longcat","glm45","glm47","functiongemma","gemma4","olmo3","gigachat3","apertus","lfm2","minimax_m2","minimax_m3","ernie45","step3","dots","ling3","poolside_v1","minicpm5","plamo3","muse_glimmer","phi4_mini_json","inkling","hf"];

export const VLLM_ROCM_PINNED_TOOL_PARSERS: readonly string[] = ["hermes","qwen3_json","granite4","qwen3_coder","qwen3_xml","step3p5","mimo","seed_oss","llama3_json","llama4_json","llama4_pythonic","pythonic","mistral","granite","granite-20b-fc","internlm","jamba","xlam","deepseek_v3","deepseek_v31","deepseek_v32","deepseek_v4","deepseek_v41","openai","kimi_k2","kimi_k3","k2_horizon","hunyuan_a13b","hy_v3","hy_v4","cohere_command3","cohere_command4","longcat","glm45","glm47","functiongemma","gemma4","olmo3","gigachat3","apertus","lfm2","minimax_m2","minimax_m3","ernie45","step3","dots","ling3","poolside_v1","minicpm5","plamo3","muse_glimmer","phi4_mini_json","inkling","hf"];

export const TABBYAPI_PINNED_TOOL_PARSERS: readonly string[] = ["mistral","mistral_old","qwen3_coder","gemma4","glm4_5","minimax_m2","harmony"];

export const RADIANCE_PINNED_TOOL_PARSERS: readonly string[] = [];

export type ModelServerAppType = 'vllm' | 'tabbyapi' | 'radiance';

export const PINNED_IMAGE_TOOL_PARSERS: Readonly<Record<string, readonly string[]>> = {
  [VLLM_IMAGE]: VLLM_PINNED_TOOL_PARSERS,
  [VLLM_ROCM_IMAGE]: VLLM_ROCM_PINNED_TOOL_PARSERS,
  [TABBYAPI_IMAGE]: TABBYAPI_PINNED_TOOL_PARSERS,
  [RADIANCE_IMAGE]: RADIANCE_PINNED_TOOL_PARSERS,
};

export interface PinnedImageToolParserSpec {
  image: string;
  appType: ModelServerAppType;
  parsers: readonly string[];
}

export const PINNED_MODEL_IMAGES: readonly PinnedImageToolParserSpec[] = [
  { image: VLLM_IMAGE, appType: 'vllm', parsers: VLLM_PINNED_TOOL_PARSERS },
  { image: VLLM_ROCM_IMAGE, appType: 'vllm', parsers: VLLM_ROCM_PINNED_TOOL_PARSERS },
  { image: TABBYAPI_IMAGE, appType: 'tabbyapi', parsers: TABBYAPI_PINNED_TOOL_PARSERS },
  { image: RADIANCE_IMAGE, appType: 'radiance', parsers: RADIANCE_PINNED_TOOL_PARSERS },
];

export interface ModelApp {
  appType?: string | undefined;
  vllmGpuVendor?: 'nvidia' | 'amd' | undefined;
  webTag?: string | undefined;
  tabbyImageTag?: string | undefined;
}

export function defaultModelImageOf(appType: ModelServerAppType, vendor?: 'nvidia' | 'amd'): string {
  if (appType === 'vllm') return vendor === 'amd' ? VLLM_ROCM_IMAGE : VLLM_IMAGE;
  if (appType === 'tabbyapi') return TABBYAPI_IMAGE;
  return RADIANCE_IMAGE;
}

export function modelImageOf(app: ModelApp): string | undefined {
  if (app.appType === 'vllm') {
    const repo = app.vllmGpuVendor === 'amd' ? 'vllm/vllm-openai-rocm' : 'vllm/vllm-openai';
    if (app.webTag && app.webTag !== VLLM_VERSION) return `${repo}:${app.webTag}`;
    return app.vllmGpuVendor === 'amd' ? VLLM_ROCM_IMAGE : VLLM_IMAGE;
  }
  if (app.appType === 'tabbyapi') return app.tabbyImageTag ? `ghcr.io/theroyallab/tabbyapi:${app.tabbyImageTag}` : TABBYAPI_IMAGE;
  if (app.appType === 'radiance') return RADIANCE_IMAGE;
  return undefined;
}

export const MODEL_DOWNLOAD_IMAGE = 'python:3.13.11-slim@sha256:2b9c9803c6a287cafa0a8c917211dddd23dcd2016f049690ee5219f5d3f1636e';

export function modelDownloadImageOf(app: ModelApp): string | undefined {
  return app.appType === 'radiance' ? MODEL_DOWNLOAD_IMAGE : modelImageOf(app);
}
