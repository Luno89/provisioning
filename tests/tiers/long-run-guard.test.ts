import { describe, expect, it } from 'vitest';
import { longRunIn, refusal } from './long-run-guard.js';

describe('the commands that start a long run', () => {
  it.each([
    'npm run ship', 'npm run ship -- --no-push', 'npm run soak', 'npm run release:check', 'npm run test', 'npm test', 'npm run test:all',
    'npm run gate -- integration:coupled', 'npm run gate -- test:integration:coupled', 'npm run test:integration:coupled',
    'npm run test:mesh-live', 'COUPLING_LIVE=1 npm run --silent test:browser-live -- --keep', 'cd /repo && nice -n 15 npm run ship > ship.log 2>&1',
    'cd apps/backend && tsx ../../tests/lib/run-live.ts v1-live', 'npx tsx tests/mesh-live.ts', 'npx tsx tests/coupling/gather.ts --only backend', 'time npm run ship',
    'git status; npm run soak', 'npx tsx tests/ship.ts --no-push', 'npx tsx tests/soak.ts', 'npm --prefix /repo run ship',
  ])('include %s', (command) => {
    expect(longRunIn(command)).toBeDefined();
  });

  it.each([
    'npm run test:unit', 'npm run test:component', 'npm run gate -- unit', 'npm run gate -- lint', 'npm run ship -- --hotfix', 'npm run ship -- --no-push --commit abc',
    'npx vitest run ../../tests/lib/gates.test.ts', 'npm run soak:schedule', 'npm run test:status', 'grep -n "npm run ship" CLAUDE.md', 'git commit -m "npm run ship runs failed first"', 'cat tests/ship.ts', 'npm run typecheck',
  ])('leave out %s', (command) => {
    expect(longRunIn(command)).toBeUndefined();
  });

  it('are read with the checkout they run in', () => {
    expect(longRunIn('cd /repo && npm run ship', '/home')).toEqual({ command: 'npm run ship', dir: '/repo' });
    expect(longRunIn('npm run soak', '/home')).toEqual({ command: 'npm run soak', dir: '/home' });
    expect(longRunIn('npm --prefix ../other run ship', '/home/x')).toEqual({ command: 'npm --prefix ../other run ship', dir: '/home/other' });
  });
});

describe('the refusal of a long run', () => {
  const none = { branch: 'main', failed: [], changed: [], since: undefined };

  it('is never given when nothing is owed', () => {
    expect(refusal('npm run ship', '/repo', none)).toBeUndefined();
  });

  it('names what is owed and exactly the commands to run first, a file owed twice only once', () => {
    const file = 'apps/backend/src/a.test.ts';
    const said = refusal('npm run ship', '/repo', { ...none, failed: [{ file, at: '2026-12-30T01:00:00.000Z', why: 'x' }], changed: [file, 'packages/provision/src/b.test.ts'], since: 'abcdef0123456789' });
    expect(said).toBe([
      'Small checks first: npm run ship is a long run, and small checks that would show a failure in minutes are still owed on this code.',
      `1 test file failed on the last run of main and has not passed on this code since: ${file} (2026-12-30T01:00:00.000Z)`,
      `2 test files of what changed since the last long run (abcdef012345) have not run on this code: ${file}, packages/provision/src/b.test.ts`,
      'Run these, then start it again:',
      '  cd /repo/apps/backend && npx vitest run --project unit src/a.test.ts',
      '  cd /repo/packages/provision && npx vitest run --project unit src/b.test.ts',
    ].join('\n'));
  });
});
