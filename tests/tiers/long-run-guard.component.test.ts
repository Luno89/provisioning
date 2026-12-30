import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { codeNow, keepPassed, passedDir } from '../lib/passed-on.js';
import { smallRepo } from '../lib/small-repo.js';
import { innerRunEnv } from './inner-run.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const HOOK = join(CHECKOUT, '.claude', 'hooks', 'long-run-guard.sh');
const A = 'apps/backend/src/a.test.ts';
const aPlace = freshPlaces('long-run-guard-');

const aRepo = (): { repo: string; first: string } => smallRepo(aPlace(), { [A]: 'a\n', 'tests/test-failures.json': '{}\n' });

function asked(command: string, cwd: string): { code: number | null; said: string; why: string | undefined } {
  const { status: code, stdout, stderr } = spawnSync('bash', [HOOK], { cwd, encoding: 'utf8', input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd }), env: { ...process.env, ...innerRunEnv({ CLAUDE_PROJECT_DIR: CHECKOUT }) } });
  const answer = stdout.trim() ? JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } } : undefined;
  expect(answer?.hookSpecificOutput.permissionDecision).toBe(answer ? 'deny' : undefined);
  return { code, said: `${stdout}${stderr}`, why: answer?.hookSpecificOutput.permissionDecisionReason };
}

describe('the hook that keeps Claude from a long run while small checks are owed', () => {
  it('refuses the long run naming the file to run alone, lets every other command through, and lets the long run through once that file passed on this code', () => {
    const { repo, first: commit } = aRepo();
    writeFileSync(join(repo, 'tests/test-failures.json'), JSON.stringify({ [A]: [{ at: '2026-12-30T00:00:00.000Z', why: 'broke', branch: 'main', commit }] }));
    const refused = asked('npm run ship -- --no-push', repo);
    expect(refused.code, refused.said).toBe(0);
    expect(refused.why).toContain(`1 test file failed on the last run of main and has not passed on this code since: ${A}`);
    expect(refused.why).toContain(`  cd ${repo}/apps/backend && npx vitest run --project unit src/a.test.ts`);

    expect(asked('npm run test:unit', repo)).toEqual({ code: 0, said: '', why: undefined });
    expect(asked('git commit -m "npm run ship runs failed first"', repo)).toEqual({ code: 0, said: '', why: undefined });

    keepPassed(passedDir(repo), codeNow(repo), [A], '2026-12-30T01:00:00.000Z');
    expect(asked('npm run ship -- --no-push', repo)).toEqual({ code: 0, said: '', why: undefined });
  });

  it('blocks nothing when nothing is owed', () => {
    const { repo } = aRepo();
    expect(asked('npm run soak', repo)).toEqual({ code: 0, said: '', why: undefined });
  });
});
