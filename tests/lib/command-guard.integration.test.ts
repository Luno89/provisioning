import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const GUARD = resolve(import.meta.dirname, '..', '..', '.claude', 'hooks', 'command-guard.sh');

function asked(tool: string, input: Record<string, string>): { refused: boolean; why: string; code: number | null } {
  const run = spawnSync('bash', [GUARD], { input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: '/home/luno/Code/provisioning' }), encoding: 'utf8' });
  const said = run.stdout.trim();
  const answer = said ? JSON.parse(said) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } } : {};
  return { refused: answer.hookSpecificOutput?.permissionDecision === 'deny', why: answer.hookSpecificOutput?.permissionDecisionReason ?? '', code: run.status };
}

const bash = (command: string) => asked('Bash', { command });

describe('the guard every Bash and file tool call passes through, holding the owner\'s rules a tool can check', () => {
  it('refuses a deadline wrapped around a command, since work ends when it finishes, fails or is stopped', () => {
    expect(bash('timeout 600 npm run decisions').refused).toBe(true);
    expect(bash('cd tests && timeout 30s npx vitest run x.test.ts').refused).toBe(true);
    expect(bash('timeout 600 npm run decisions').why).toMatch(/no deadlines/i);
  });

  it('refuses a push, which only the owner makes', () => {
    expect(bash('git push origin main').refused).toBe(true);
    expect(bash('git -C .claude/worktrees/x push').refused).toBe(true);
    expect(bash('git status && git push').refused).toBe(true);
  });

  it('refuses stopping processes by a pattern, which can match the shell running it', () => {
    expect(bash('pkill -f vitest').refused).toBe(true);
    expect(bash('killall node').refused).toBe(true);
    expect(bash('for p in $(pgrep -f "vitest run"); do kill $p; done').refused).toBe(true);
    expect(bash('kill $(pgrep -f root-services)').refused).toBe(true);
    expect(bash('pgrep -fa vitest').refused).toBe(false);
  });

  it('refuses reading or touching the backend\'s secrets file and data folder, by command or by file tool', () => {
    expect(bash('cat apps/backend/.env').refused).toBe(true);
    expect(bash('ls /home/luno/Code/provisioning/apps/backend/data/dev').refused).toBe(true);
    expect(asked('Read', { file_path: '/home/luno/Code/provisioning/apps/backend/.env' }).refused).toBe(true);
    expect(asked('Edit', { file_path: '/home/luno/Code/provisioning/apps/backend/data/x.json' }).refused).toBe(true);
    expect(asked('Grep', { path: 'apps/backend/data' }).refused).toBe(true);
  });

  it('refuses a gate piped through tail and then chained with &&, where the pipe hides the gate\'s exit code', () => {
    expect(bash('npm run lint | tail -5 && git commit -m x').refused).toBe(true);
    expect(bash('npm run lint | tail -5 && git commit -m x').why).toMatch(/exit code/);
  });

  it('refuses the VM suites in rounds and the live suites together by hand, which are the nightly run\'s', () => {
    for (const command of [
      'npm run test:vm-live mesh routing',
      'npm run test:e2e',
      'npx tsx tests/release.ts --check',
    ]) {
      expect(bash(command).refused, command).toBe(true);
    }
    expect(bash('npm run test:e2e').why).toMatch(/Claude's own guard.*nightly run's.*npm run test:<name>-live/s);
  });

  it('lets the whole soak run when the owner asks for it (owner, 2026-12-19: "ok run the soak")', () => {
    for (const command of [
      'npm run soak',
      'cd /home/luno/Code/koala-soak && npm run soak > soak.log 2>&1',
      'npm run release:check',
      'npx tsx tests/soak.ts',
    ]) {
      expect(bash(command).refused, command).toBe(false);
    }
  });

  it('lets one live or VM suite that tests what changed run alone (owner, 2026-12-14: "you still need to be able to run this")', () => {
    for (const command of ['npm run test:v1-live', 'COUPLING_LIVE=1 npm run --silent test:browser-live -- --keep', 'npx tsx tests/mesh-live.ts', 'npm run test:world-builder-live']) {
      expect(bash(command).refused, command).toBe(false);
    }
  });

  it('lets the merge lane, the release, the soak\'s installer and the live suites\' own tier tests through', () => {
    for (const command of ['npm run ship -- --no-push', 'npm run gate -- unit', 'npm run release -- --no-push', 'npm run soak:schedule', 'npx vitest run ../../tests/lib/gates.test.ts', 'grep -n "npm run soak" CLAUDE.md']) {
      expect(bash(command).refused, command).toBe(false);
    }
  });

  it('lets everyday commands and file reads through untouched', () => {
    for (const command of ['npm run lint', 'git status --short', 'kill 1234', 'grep -n timeout tests/plan.md', 'npm run lint > lint.log 2>&1; echo "lint $?"', 'tail -5 log.txt', 'cat apps/backend/package.json', 'git log --oneline -3']) {
      expect(bash(command).refused, command).toBe(false);
    }
    expect(asked('Read', { file_path: '/home/luno/Code/provisioning/apps/backend/src/index.ts' }).refused).toBe(false);
    expect(bash('npm run lint').code).toBe(0);
  });
});
