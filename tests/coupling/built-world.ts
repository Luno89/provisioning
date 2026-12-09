import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { temporalWorld, WORKERS, type TemporalWorld } from './temporal-edges.js';

export interface BuiltWorld { program: ts.Program; world: TemporalWorld }

export function buildWorld(src: string): BuiltWorld {
  const config = ts.getParsedCommandLineOfConfigFile(join(src, '../tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (problem) => { throw new Error(String(problem.messageText)); } });
  if (!config) throw new Error(`the tsconfig beside ${src} could not be read`);
  const workflowFiles = readdirSync(join(src, 'workflows')).filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.test.ts')).map((entry) => join(src, 'workflows', entry));
  const program = ts.createProgram([...workflowFiles, ...Object.values(WORKERS).map((file) => join(src, file))], { ...config.options, noEmit: true });
  return { program, world: temporalWorld(program, src) };
}
