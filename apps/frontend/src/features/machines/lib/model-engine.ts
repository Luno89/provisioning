const ENGINE_OF_CACHE: Record<string, string> = {
  'vllm-model-cache': 'vLLM',
  'tabbyapi-model-cache': 'TabbyAPI',
  'radiance-model-cache': 'Radiance',
}

export const engineOfCache = (cache: string): string => ENGINE_OF_CACHE[cache] ?? cache
