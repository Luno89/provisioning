import type { ModelServerAppType } from '../../platform/index.js';

const VLLM_PROBE_SCRIPT = 'import json; from vllm.entrypoints.openai.tool_parsers import ToolParserManager; print(json.dumps(sorted(ToolParserManager.list_registered())))';

const TABBY_PROBE_SCRIPT = 'import json, pkgutil, importlib; m = importlib.import_module("common.tool_parsers"); print(json.dumps(sorted(info.name for info in pkgutil.iter_modules(m.__path__))))';

export function imageParserProbeCommand(appType: ModelServerAppType): string[] | undefined {
  if (appType === 'vllm') return ['python3', '-c', VLLM_PROBE_SCRIPT];
  if (appType === 'tabbyapi') return ['python3', '-c', TABBY_PROBE_SCRIPT];
  return undefined;
}

export function parseProbedToolParsers(stdout: string, image: string): string[] {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (!line.startsWith('[')) continue;
    const parsed: unknown = JSON.parse(line);
    if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string' && item.trim().length > 0)) {
      throw new Error(`Could not read registered tool call parsers from ${image}: expected a JSON list of parser names`);
    }
    return [...new Set(parsed.map((item) => item.trim()))];
  }
  throw new Error(`Could not read registered tool call parsers from ${image}: output contained no JSON parser list`);
}
