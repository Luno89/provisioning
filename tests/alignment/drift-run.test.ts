import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writingsIn } from './drift-run.js';

describe('the writings whose quotes of the owner drift holds to the register', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'writings-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const write = (file: string, text: string): void => {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  };

  it('reads CLAUDE.md, every rule file, those in folders too, and every plan', () => {
    write('CLAUDE.md', 'the rules');
    write('.claude/rules/tests.md', 'on tests');
    write('.claude/rules/backend/routes.md', 'on routes');
    write('.claude/rules/notes.txt', 'not a rule');
    write('docs/plans/login.md', 'the plan');
    expect(writingsIn(root)).toEqual([
      { file: 'CLAUDE.md', text: 'the rules' },
      { file: '.claude/rules/backend/routes.md', text: 'on routes' },
      { file: '.claude/rules/tests.md', text: 'on tests' },
      { file: 'docs/plans/login.md', text: 'the plan' },
    ]);
  });

  it('reads what there is when a repository has no rules or plans', () => {
    write('CLAUDE.md', 'the rules');
    expect(writingsIn(root)).toEqual([{ file: 'CLAUDE.md', text: 'the rules' }]);
  });
});
