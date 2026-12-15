import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const FIXTURES = join(import.meta.dirname, '..', 'testing', 'fixtures');

function complaints(file: string): string[] {
  const parsed = ts.getParsedCommandLineOfConfigFile(join(import.meta.dirname, '..', 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
  if (!parsed) throw new Error('packages/environments/tsconfig.json could not be read');
  const program = ts.createProgram([join(FIXTURES, file)], parsed.options);
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}

describe('a dependency', () => {
  it('is refused by the type checker when its step cannot be wiped, so no dependency lacks one of setup, ready, wipe and remove', () => {
    expect(complaints('dependency-without-wipe.ts').join('\n')).toMatch(/Property 'wipe' is missing/);
  });

  it('is refused by the type checker when its step cannot say what it wiped is gone, so no wipe is called done while the dependency still holds it', () => {
    expect(complaints('dependency-without-gone.ts').join('\n')).toMatch(/Property 'gone' is missing/);
  });

  it('is taken by the type checker with every one of its four steps', () => {
    expect(complaints('dependency-with-every-step.ts')).toEqual([]);
  });
});
