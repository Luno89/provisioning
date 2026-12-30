import { describe, expect, it } from 'vitest';
import { E2E_STEPS, LOWER_STEPS, RELEASE_STEPS, SOAK_STEPS, type GateStep, type StepBook, type StepFailed, type StepPassed } from './gates.js';
import { firstCauseIn, laneLost, overBudgetIn, roundFailed, timingKept, timingSaid, summarising, summaryRows, summarySaid, withSummary } from './run-summary.js';

const stepOf = (script: string): GateStep => [...LOWER_STEPS, ...SOAK_STEPS].find((step) => step.script === script)!;
const passed = (script: string, minutes: number): StepPassed => ({ name: stepOf(script).name, script, minutes, at: '2026-12-28T14:00:00.000Z' });
const failed = (script: string, why: string[], more: Partial<StepFailed> = {}): StepFailed => ({ name: stepOf(script).name, script, at: '2026-12-28T14:30:00.000Z', why, ...more });

const REHEARSAL = [
  '18:00:57 ▶ root\'s registry is given the image, and release-watch.sh moves root onto it',
  '18:00:57     ▶ Seeding catalogues',
  '18:00:58     2 passed, 0 failed: signed in as koala-e2e',
  '18:00:59     [seed] failed: MongoServerError: An existing index has the same name as the requested index.',
  '18:00:59     at Connection.sendCommand (/opt/nowrinkles/node_modules/mongodb/src/cmap/connection.ts:561:17)',
  '18:01:32     [seed] everything already up to date',
  '18:01:32 ✗ root\'s registry is given the image, and release-watch.sh moves root onto it (root-on-previous) failed:',
  '18:01:32 Error: exited 1 running: sudo bash /opt/nowrinkles/scripts/root-node/release-watch.sh v2026.12.18',
  '18:01:32 dist/assets/Settings-BQOLX0yA.js             37.29 kB │ gzip:    10.18 kB',
  '18:01:33 1 step of release-live failed:',
  '18:01:33   ✗ root\'s registry is given the image, and release-watch.sh moves root onto it (root-on-previous, dependent): Error: exited 1 running',
].join('\n');

describe('the first cause a live or VM suite\'s log names', () => {
  it('is the first step that failed and the first error its own output named, which can come before the step gave up', () => {
    expect(firstCauseIn(REHEARSAL)).toEqual([
      '✗ root\'s registry is given the image, and release-watch.sh moves root onto it (root-on-previous) failed',
      '[seed] failed: MongoServerError: An existing index has the same name as the requested index.',
    ]);
  });

  it('is the line under the failed step when nothing it said before names an error', () => {
    const log = ['▶ the owner signs in', '  asked for the password', '✗ the owner signs in (signs-in) failed, and the suite goes on: what it checks leaves the world as the steps after it need:', 'the page closed', '', '▶ a second machine joins', '✗ a second machine joins (joins) failed:', 'Error: the join exited 1'].join('\n');
    expect(firstCauseIn(log)).toEqual(['✗ the owner signs in (signs-in) failed', 'the page closed']);
  });

  it('never takes an error another step said for the step that failed', () => {
    const log = ['▶ the first step', '  Error: one it recovered from', '▶ the second step', '  working', '✗ the second step (second) failed:', 'AssertionError: the store answered 500'].join('\n');
    expect(firstCauseIn(log)).toEqual(['✗ the second step (second) failed', 'AssertionError: the store answered 500']);
  });

  it('is the error the suite ended on when no step of it failed', () => {
    const log = ['▶ the owner removes them', '    still waiting for Navidrome refusing them (Navidrome still answers them 200)', 'Error: of the owner\'s deployments, odoo-1 is gone while the suite ran', '    at Object.untouched (/repo/tests/lib/made-here.ts:43:13)'].join('\n');
    expect(firstCauseIn(log)).toEqual(['Error: of the owner\'s deployments, odoo-1 is gone while the suite ran']);
  });

  it('is nothing when the log names no failure, and a long line is cut', () => {
    expect(firstCauseIn('▶ a step\n  done\n')).toBeUndefined();
    const long = firstCauseIn(`Error: ${'x'.repeat(900)}`)!;
    expect(long[0]!.length).toBeLessThanOrEqual(400);
    expect(long[0]!.endsWith('…')).toBe(true);
  });
});

describe('the summary a ship or a soak ends on', () => {
  const steps = [...LOWER_STEPS, ...SOAK_STEPS];
  const disk = 'there is not room for 2 test runs where tests write; it is said above';

  it('still names every failure when the run was ended by a thrown error, as the soak that ran out of disk did not', () => {
    const book: StepBook = {
      kept: [passed('setup:binaries', 0), passed('test:unit', 5.6), passed('lint', 2.8), passed('test:browser-live', 0.6), passed('test:v1-live', 9), passed('test:odoo-release-live', 18.3), passed('test:collaborators-live', 4.3)],
      failed: [
        failed('test:integration:coupled', ['apps/backend/src/a.integration.test.ts > holds: expected 1 to be 2', 'apps/backend/src/b.integration.test.ts > holds: expected 3 to be 4'], { minutes: 9.8 }),
        failed('test:sharing-live', ['tests/sharing-live.ts: failed: Error: of the owner\'s deployments, odoo-1 is gone while the suite ran; exited with code 1; kept in /repo/tests/.vm-logs/sharing-live-1'], { minutes: 7.1 }),
      ],
    };
    const ran = ['setup:binaries', 'test:unit', 'lint', 'test:integration:coupled', 'test:browser-live', 'test:v1-live', 'test:odoo-release-live', 'test:collaborators-live', 'test:sharing-live'];
    const rows = summaryRows(steps, book, ran, { ended: disk });
    const of = (script: string) => rows.find((row) => row.step.script === script)!;
    expect(of('test:integration:coupled')).toMatchObject({ result: 'failed', minutes: 9.8, cause: ['apps/backend/src/a.integration.test.ts > holds: expected 1 to be 2'], more: 1 });
    expect(of('test:sharing-live')).toMatchObject({ result: 'failed', minutes: 7.1 });
    expect(of('test:coupling')).toMatchObject({ result: 'not run', said: `the run ended first: ${disk}` });
    for (const vm of RELEASE_STEPS) expect(of(vm.script)).toMatchObject({ result: 'not run', said: `the run ended first: ${disk}` });
    const said = summarySaid('soak', '8fe03a34f3914d10aaaaaaaaaaaaaaaaaaaaaaaa', rows, 66.5, ['each VM suite\'s own log: /repo/tests/.vm-logs']);
    expect(said).toContain('✗ failed   integration:coupled');
    expect(said).toContain('apps/backend/src/a.integration.test.ts > holds: expected 1 to be 2');
    expect(said).toContain('and 1 more');
    expect(said).toContain('✗ failed   sharing-live');
    expect(said).toContain('odoo-1 is gone while the suite ran');
    expect(said).toContain(`– not run  restore-live: the run ended first: ${disk}`);
    expect(said).toContain('7 passed, 2 failed, 9 not run');
    expect(said).toContain('each VM suite\'s own log: /repo/tests/.vm-logs');
    expect(said.split('\n')[0]).toBe('━━ what this soak of 8fe03a34f391 found, in 66.5 min');
  });

  it('counts failures, never the lines one failure was told in: a single test that failed with where it failed is one failure and no more', () => {
    const one = 'apps/backend/src/a.container.test.ts: holds: expected \'healthy\' to be \'unhealthy\' // Object.is equality\n    at apps/backend/src/a.container.test.ts:93:25\n    93| expect(read.health).toBe(\'unhealthy\');';
    const other = 'apps/backend/src/b.container.test.ts: holds: expected 3 to be 4\n    at apps/backend/src/b.container.test.ts:7:1';
    const alone = summaryRows(steps, { kept: [], failed: [failed('test:integration:coupled', [one])] }, ['test:integration:coupled'], {});
    const row = alone.find((found) => found.step.script === 'test:integration:coupled')!;
    expect(row.cause).toEqual(['apps/backend/src/a.container.test.ts: holds: expected \'healthy\' to be \'unhealthy\' // Object.is equality']);
    expect(row.more).toBeUndefined();
    expect(summarySaid('ship', '5df01231314e4d10aaaaaaaaaaaaaaaaaaaaaaaa', alone, 40, [])).not.toContain('more, each in');
    const two = summaryRows(steps, { kept: [], failed: [failed('test:integration:coupled', [one, other])] }, ['test:integration:coupled'], {});
    expect(two.find((found) => found.step.script === 'test:integration:coupled')).toMatchObject({ more: 1 });
    expect(summarySaid('ship', '5df01231314e4d10aaaaaaaaaaaaaaaaaaaaaaaa', two, 40, [])).toContain('and 1 more, each in');
  });

  it('says of a step it did not run which commit its pass is carried from, and of one that never got its turn why', () => {
    const carried: StepPassed = { ...passed('lint', 0), scope: { ran: 'nothing', since: 'abcdef0123456789abcdef0123456789abcdef01', passedAt: '2026-12-27T10:00:00.000Z' } };
    const book: StepBook = {
      kept: [passed('setup:binaries', 0), carried, passed('test:unit', 5)],
      failed: [failed('test:browser-live', ['not run: the dev stack is not there to run it against (root does not answer)'])],
    };
    const rows = summaryRows([...LOWER_STEPS, ...E2E_STEPS.slice(0, 1)], book, ['test:unit', 'test:browser-live'], { commit: '1111111111112222222222223333333333334444', stopped: 'the pinned binaries failed, so the run stops here' });
    expect(rows.map((row) => [row.step.script, row.result, row.said])).toEqual([
      ['setup:binaries', 'carried', 'passed on this commit, 111111111111, at 2026-12-28T14:00:00.000Z'],
      ['test:unit', 'passed', undefined],
      ['lint', 'carried', 'from abcdef012345, where it passed at 2026-12-27T10:00:00.000Z: nothing it covers changed since'],
      ['test:integration:coupled', 'not run', 'the pinned binaries failed, so the run stops here'],
      ['test:coupling', 'not run', 'the pinned binaries failed, so the run stops here'],
      ['test:browser-live', 'not run', 'the dev stack is not there to run it against (root does not answer)'],
    ]);
    const said = summarySaid('ship', '1111111111112222222222223333333333334444', rows, 12, []);
    expect(said).toContain('→ carried  lint: from abcdef012345');
    expect(said).toContain('✓ passed   unit: typecheck and the unit tier · 5 min');
    expect(said).toContain('1 passed, 2 carried, 3 not run');
  });

  it('lists what took much longer than usual before any step\'s pass or failure, and says nothing of it when nothing did', () => {
    const rows = summaryRows(steps.slice(0, 2), { kept: [passed('setup:binaries', 1)], failed: [failed('test:unit', ['a.test.ts: broke'])] }, ['setup:binaries', 'test:unit'], {});
    const slow = ['tests/coupling/shell-trace.integration.test.ts took 64.7 min, usually 66 s over its last 5 runs', 'the unit layer of apps/backend took 12.0 min, usually 90 s over its last 5 runs'];
    const said = summarySaid('ship', 'a'.repeat(40), rows, 100, ['its logs'], slow).split('\n');
    expect(said.slice(0, 4)).toEqual(['━━ what this ship of aaaaaaaaaaaa found, in 100 min', '  ‼ much slower than usual:', `      ${slow[0]}`, `      ${slow[1]}`]);
    expect(said[4]).toContain('✓ passed');
    expect(summarySaid('ship', 'a'.repeat(40), rows, 100, [], [])).not.toContain('much slower');
  });

  it('names a failed VM suite\'s log beside its cause', () => {
    const book: StepBook = { kept: [], failed: [failed('test:release-live', ['✗ root moves onto the release (root-on-previous) failed', '[seed] failed: MongoServerError: An existing index has the same name'], { minutes: 15.9, log: '/repo/tests/.vm-logs/test-release-live-1.log' })] };
    const said = summarySaid('soak', 'a'.repeat(40), summaryRows(RELEASE_STEPS.slice(-1), book, ['test:release-live'], {}), 20, []);
    expect(said).toContain('✗ failed   release-live: the release rehearsal · 15.9 min');
    expect(said).toContain('    ✗ root moves onto the release (root-on-previous) failed');
    expect(said).toContain('    [seed] failed: MongoServerError: An existing index has the same name');
    expect(said).toContain('    its log: /repo/tests/.vm-logs/test-release-live-1.log');
  });
});

describe('what a VM suite that did not pass is booked as', () => {
  const step = stepOf('test:release-live');

  it('is a failure with the first cause its own log named, its minutes and where that log is', () => {
    expect(roundFailed({ step, minutes: 15.9, log: '/repo/tests/.vm-logs/test-release-live-1.log' }, REHEARSAL, '2026-12-28T18:02:00.000Z')).toEqual({
      name: step.name,
      script: 'test:release-live',
      at: '2026-12-28T18:02:00.000Z',
      why: ['✗ root\'s registry is given the image, and release-watch.sh moves root onto it (root-on-previous) failed', '[seed] failed: MongoServerError: An existing index has the same name as the requested index.'],
      minutes: 15.9,
      log: '/repo/tests/.vm-logs/test-release-live-1.log',
    });
  });

  it('says so when its log names no failure, and is not run, with why, when it never started', () => {
    expect(roundFailed({ step, minutes: 1, log: '/l' }, 'nothing\n', 'at').why).toEqual(['its log names no step that failed and no error it ended on']);
    expect(roundFailed({ step, minutes: 0, log: '/l', notRun: 'world A could not be built: no disk' }, '', 'at')).toEqual({ name: step.name, script: 'test:release-live', at: 'at', why: ['not run: world A could not be built: no disk'] });
  });

  it('is the file that changed under it, and not what its log says, when a change in the checkout voided it', () => {
    expect(roundFailed({ step, minutes: 15.9, log: '/l', voided: 'apps/backend/src/index.ts changed in the checkout while it ran' }, REHEARSAL, 'at')).toEqual({ name: step.name, script: 'test:release-live', at: 'at', why: ['apps/backend/src/index.ts changed in the checkout while it ran'], minutes: 15.9, log: '/l' });
  });
});

describe('the timing lines a run reports once, in its summary', () => {
  const R = 'over budget (reported until a baseline)';
  const unitLog = [
    ' ✓ |unit| src/a.test.ts (3 tests) 12ms',
    'over budget, reported until each layer has a baseline:',
    `  src/k3s.test.ts > root's k3s > fails once its unit has failed: 2.8 s, past the 1 s budget of a unit test, ${R}`,
    `  src/quick.test.ts > is a little slow: 1.1 s, past the 1 s budget of a unit test, ${R}`,
    `the unit layer took 5.6 min, past its 2.0 min budget, ${R}`,
  ].join('\n');
  const gatherLog = [
    'backend unit over budget, reported until each layer has a baseline:',
    `  src/k3s.test.ts > root's k3s > fails once its unit has failed: 2.5 s, past the 1 s budget of a unit test, ${R}`,
    `  src/vm.container.test.ts: its shared setup took 600 s, past the 120 s budget of the setup of a container test, ${R}`,
  ].join('\n');
  const slower = [
    'test a.dependency.test.ts > brings a database up: 44 s, usually 13 s over its last 5 runs',
    'test b.test.ts > is never put into another account: 9 s, usually 2 s over its last 4 runs',
    'step lint: 5.0 min, usually 90 s over its last 3 runs',
    'test c.test.ts > barely: 9 s, usually 4 s over its last 4 runs',
  ];

  it('finds each test over budget once in what the steps said, though two steps ran it, keeping its slower time', () => {
    expect(overBudgetIn([unitLog, gatherLog])).toEqual([
      `src/k3s.test.ts > root's k3s > fails once its unit has failed: 2.8 s, past the 1 s budget of a unit test, ${R}`,
      `src/quick.test.ts > is a little slow: 1.1 s, past the 1 s budget of a unit test, ${R}`,
      `the unit layer took 5.6 min, past its 2.0 min budget, ${R}`,
      `src/vm.container.test.ts: its shared setup took 600 s, past the 120 s budget of the setup of a container test, ${R}`,
    ]);
  });

  it('says how many were over budget and slower than usual, with the worst few of each and where every line is', () => {
    expect(timingSaid(overBudgetIn([unitLog, gatherLog]), slower, '/repo/tests/.gate-logs/run/timings.txt', 2)).toEqual([
      'timing, a guide and not a gate: 4 over budget (reported until a baseline), 4 slower than usual; every line: /repo/tests/.gate-logs/run/timings.txt',
      '  over budget, the worst 2:',
      '    src/vm.container.test.ts: its shared setup took 600 s, past the 120 s budget of the setup of a container test',
      '    src/k3s.test.ts > root\'s k3s > fails once its unit has failed: 2.8 s, past the 1 s budget of a unit test',
      '  slower than usual, the worst 2:',
      '    test b.test.ts > is never put into another account: 9 s, usually 2 s over its last 4 runs',
      '    test a.dependency.test.ts > brings a database up: 44 s, usually 13 s over its last 5 runs',
    ]);
  });

  it('says nothing when nothing was over budget or slower, and only the kind there is', () => {
    expect(timingSaid([], [], '/t', 3)).toEqual([]);
    expect(timingSaid([], slower.slice(2, 3), '/t', 3)).toEqual([
      'timing, a guide and not a gate: 1 slower than usual; every line: /t',
      '  slower than usual, the worst 1:',
      '    step lint: 5.0 min, usually 90 s over its last 3 runs',
    ]);
  });

  it('keeps every line for the file on disk', () => {
    expect(timingKept(['a over'], ['b slower'])).toBe('over budget (reported until a baseline):\na over\n\nslower than usual:\nb slower\n');
  });
});

describe('a run that can no longer pass its lane', () => {
  it('says so once, at the first failure, and carries on booking every result', () => {
    const lines: string[] = [];
    const booked: string[] = [];
    const hooks = summarising('soak', { onPass: (ran) => { booked.push(`+${ran.script}`); }, onFail: (one) => { booked.push(`-${one.script}`); } }, (line) => lines.push(line));
    hooks.onPass(passed('test:unit', 5));
    expect(lines).toEqual([]);
    hooks.onFail(failed('test:integration:coupled', ['a test failed']));
    hooks.onFail(failed('test:sharing-live', ['another']));
    expect(lines).toEqual(['this run can no longer soak since integration:coupled; it carries on to learn the rest']);
    expect(booked).toEqual(['+test:unit', '-test:integration:coupled', '-test:sharing-live']);
    expect(hooks.ran()).toEqual(['test:unit', 'test:integration:coupled', 'test:sharing-live']);
    expect(laneLost('ship', failed('lint', ['x']))).toBe('this run can no longer ship since lint; it carries on to learn the rest');
  });
});

describe('a run whose steps throw', () => {
  it('prints its summary all the same, told what ended it, and the error still ends the run', async () => {
    const said: string[] = [];
    await expect(withSummary(async () => { throw new Error('there is not room for 2 test runs'); }, (ended) => `summary; ended by: ${ended}`, (text) => said.push(text))).rejects.toThrow('there is not room for 2 test runs');
    expect(said).toEqual(['summary; ended by: there is not room for 2 test runs']);
  });

  it('prints its summary once when nothing threw', async () => {
    const said: string[] = [];
    expect(await withSummary(async () => 7, (ended) => `summary; ended by: ${ended}`, (text) => said.push(text))).toBe(7);
    expect(said).toEqual(['summary; ended by: undefined']);
  });
});
