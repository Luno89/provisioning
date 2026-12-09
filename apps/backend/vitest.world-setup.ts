import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect } from 'vitest';
import { keepBuiltWorld } from '../../tests/coupling/built-world.js';
import { temporalWorld, WORKERS } from '../../tests/coupling/temporal-edges.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), 'src');
const WANTING = join(SRC, 'worker-activities.component.test.ts');

if (expect.getState().testPath === WANTING) {
  const configPath = join(SRC, '../tsconfig.json');
  const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (problem) => { throw new Error(String(problem.messageText)); } });
  if (!config) throw new Error('the backend tsconfig could not be read');
  const workflowFiles = readdirSync(join(SRC, 'workflows')).filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.test.ts')).map((entry) => join(SRC, 'workflows', entry));
  const program = ts.createProgram([...workflowFiles, ...Object.values(WORKERS).map((file) => join(SRC, file))], { ...config.options, noEmit: true });
  keepBuiltWorld({ program, world: temporalWorld(program, SRC) });
}
