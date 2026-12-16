import type { TemplateMarker, ToolCallParser } from './tool-call-parsers.js';

export interface ToolCallParserRule {
  parser: string;
  label: string;
  template: readonly TemplateMarker[];
  names: readonly string[];
}

export const TOOL_CALL_PARSER_RULES: readonly ToolCallParserRule[] = [
  { parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3', template: [{ contains: '<tool_call>' }, { matches: '\\{\\\\?"name\\\\?": <function-name>, \\\\?"arguments\\\\?": <args-' }], names: [] },
  { parser: 'qwen3_json', label: 'Qwen 3, as hermes', template: [], names: [] },
  { parser: 'granite4', label: 'Granite 4.0', template: [{ contains: '<tool_call>' }, { matches: '\\{\\\\?"name\\\\?": <function-name>, \\\\?"arguments\\\\?": <args-' }], names: ['(^|/)granite-4\\.0-'] },
  { parser: 'qwen3_coder', label: 'Qwen 3.5, 3.6', template: [{ matches: '<tool_call>(\\\\n|\\n)<function=' }], names: [] },
  { parser: 'qwen3_xml', label: 'Qwen3-Coder', template: [{ matches: '<tool_call>(\\\\n|\\n)<function=' }], names: ['(^|/)qwen3-coder-'] },
  { parser: 'step3p5', label: 'Step 3.5', template: [{ matches: '<tool_call>(\\\\n|\\n)<function=' }], names: ['(^|/)step-3\\.[57]-flash'] },
  { parser: 'mimo', label: 'MiMo', template: [{ matches: '<tool_call>(\\\\n|\\n)<function=' }], names: ['(^|/)mimo-v2'] },
  { parser: 'seed_oss', label: 'Seed-OSS', template: [{ contains: '<seed:tool_call>' }], names: [] },
  { parser: 'llama3_json', label: 'Llama 3.1, 3.2, 3.3', template: [{ matches: '\\{\\\\?"name\\\\?": function name, \\\\?"parameters\\\\?": dictionary of argument name and its value\\}' }], names: [] },
  { parser: 'llama4_json', label: 'Llama 4, as JSON', template: [], names: [] },
  { parser: 'llama4_pythonic', label: 'Llama 4', template: [{ contains: '[func_name1(param1=value1, param2=value2), func_name2(...)]' }], names: [] },
  { parser: 'pythonic', label: 'Pythonic (Llama 3.2 small, ToolACE)', template: [], names: [] },
  { parser: 'mistral', label: 'Mistral', template: [{ contains: '[TOOL_CALLS]' }], names: ['^mistralai/', '(^|/)(mistral|mixtral)-'] },
  { parser: 'mistral_old', label: 'Mistral (legacy)', template: [], names: [] },
  { parser: 'granite', label: 'Granite 3', template: [{ contains: '<|tool_call|>' }], names: [] },
  { parser: 'granite-20b-fc', label: 'Granite 20B Function Calling', template: [], names: [] },
  { parser: 'internlm', label: 'InternLM 2.5', template: [], names: [] },
  { parser: 'jamba', label: 'Jamba 1.5', template: [], names: [] },
  { parser: 'xlam', label: 'xLAM', template: [{ matches: '\\[\\{\\\\?"name\\\\?": \\\\?"tool_call_name\\\\?", \\\\?"arguments\\\\?": ' }], names: [] },
  { parser: 'deepseek_v3', label: 'DeepSeek V3, R1', template: [{ matches: "<｜tool▁call▁begin｜>'\\s*\\+\\s*tool\\['type'\\]" }], names: [] },
  { parser: 'deepseek_v31', label: 'DeepSeek V3.1', template: [{ matches: "<｜tool▁call▁begin｜>'\\s*\\+\\s*tool\\['function'\\]\\['name'\\]" }], names: [] },
  { parser: 'deepseek_v32', label: 'DeepSeek V3.2', template: [], names: [] },
  { parser: 'deepseek_v4', label: 'DeepSeek V4', template: [], names: [] },
  { parser: 'deepseek_v41', label: 'DeepSeek V4.1', template: [], names: [] },
  { parser: 'openai', label: 'gpt-oss', template: [{ contains: '<|call|>' }], names: [] },
  { parser: 'harmony', label: 'Harmony (gpt-oss)', template: [{ contains: '<|call|>' }], names: [] },
  { parser: 'kimi_k2', label: 'Kimi K2', template: [{ contains: '<|tool_calls_section_begin|>' }], names: [] },
  { parser: 'kimi_k3', label: 'Kimi K3', template: [], names: [] },
  { parser: 'k2_horizon', label: 'K2 Horizon', template: [], names: [] },
  { parser: 'hunyuan_a13b', label: 'Hunyuan A13B', template: [{ matches: '<tool_calls>\\[\\{\\\\?"name\\\\?": \\\\?"func_name1\\\\?"' }], names: [] },
  { parser: 'hy_v3', label: 'Hunyuan 3', template: [], names: [] },
  { parser: 'hy_v4', label: 'Hunyuan 4', template: [], names: [] },
  { parser: 'cohere_command3', label: 'Command A Reasoning', template: [], names: [] },
  { parser: 'cohere_command4', label: 'Command A Plus', template: [], names: [] },
  { parser: 'longcat', label: 'LongCat Flash', template: [{ contains: '<longcat_tool_call>' }], names: [] },
  { parser: 'glm45', label: 'GLM 4.5, 4.6', template: [{ matches: '<tool_call>\\{function-name\\}(\\\\n|\\n)<arg_key>' }], names: [] },
  { parser: 'glm4_5', label: 'GLM 4.5', template: [{ matches: '<tool_call>\\{function-name\\}(\\\\n|\\n)<arg_key>' }], names: [] },
  { parser: 'glm47', label: 'GLM 4.7', template: [{ contains: '<tool_call>{function-name}<arg_key>' }], names: [] },
  { parser: 'functiongemma', label: 'FunctionGemma', template: [], names: [] },
  { parser: 'gemma4', label: 'Gemma 4', template: [{ contains: '<|tool_call>call:' }], names: [] },
  { parser: 'olmo3', label: 'Olmo 3', template: [{ contains: '<function_calls>' }], names: [] },
  { parser: 'gigachat3', label: 'GigaChat 3', template: [{ contains: "'role': 'function call'" }], names: [] },
  { parser: 'apertus', label: 'Apertus', template: [{ contains: '<|tools_prefix|>' }], names: [] },
  { parser: 'lfm2', label: 'LFM2', template: [{ contains: '<|tool_call_start|>' }], names: [] },
  { parser: 'minimax_m2', label: 'MiniMax M2', template: [{ contains: '<minimax:tool_call>' }], names: [] },
  { parser: 'minimax_m3', label: 'MiniMax M3', template: [], names: [] },
  { parser: 'ernie45', label: 'ERNIE 4.5', template: [{ matches: '<tool_call>(\\\\n|\\n)\\{\\\\?"name\\\\?": \\\\?"\'' }], names: ['(^|/)ernie-4\\.5-'] },
  { parser: 'step3', label: 'Step 3', template: [{ contains: '<steptml:invoke name=' }], names: [] },
  { parser: 'dots', label: 'dots.llm', template: [], names: [] },
  { parser: 'ling3', label: 'Ling 3', template: [], names: [] },
  { parser: 'poolside_v1', label: 'Poolside', template: [], names: [] },
  { parser: 'minicpm5', label: 'MiniCPM 5', template: [], names: [] },
  { parser: 'plamo3', label: 'PLaMo 3', template: [], names: [] },
  { parser: 'muse_glimmer', label: 'Muse Glimmer', template: [], names: [] },
  { parser: 'phi4_mini_json', label: 'Phi-4-mini', template: [], names: [] },
  { parser: 'inkling', label: 'Inkling', template: [], names: [] },
  { parser: 'hf', label: 'The model\'s own response template', template: [], names: [] },
];

const RULES_BY_PARSER = new Map(TOOL_CALL_PARSER_RULES.map((rule) => [rule.parser, rule]));

export function parsersForImageNames(names: readonly string[]): ToolCallParser[] {
  const seen = new Set<string>();
  const rows: ToolCallParser[] = [];
  for (const raw of names) {
    const parser = raw.trim();
    if (!parser || seen.has(parser)) continue;
    seen.add(parser);
    const rule = RULES_BY_PARSER.get(parser);
    rows.push(rule
      ? { parser, label: rule.label, template: [...rule.template], names: [...rule.names], shipped: true }
      : { parser, label: parser, template: [], names: [], shipped: false });
  }
  return rows;
}
