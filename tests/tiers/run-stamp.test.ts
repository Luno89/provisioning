import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN_PARENT_VARIABLE, RUN_VARIABLE, runEnv, runOfEnv, TESTS_FOLDER } from '@koala/environments';
import { THIS_CHECKOUT } from '@koala/provision/testing';
import { describe, expect, it } from 'vitest';
import { ownRunUnlessGiven } from './own-run.js';
import { thisRun } from './run-stamp.js';

describe('the run a tier runner or the gather starts', () => {
  it('is this process in this checkout, under the shared folder when one is named and the system\'s otherwise', async () => {
    const run = await thisRun({});
    expect(run).toMatchObject({ root: join(tmpdir(), TESTS_FOLDER), checkout: THIS_CHECKOUT, pid: process.pid });
    expect(runOfEnv(runEnv(run), run.root)).toEqual(run);
    expect((await thisRun({ KOALA_TEST_SHARED: '/shared' })).root).toBe(join('/shared', TESTS_FOLDER));
  });

  it('is made for a vitest started by hand, with its parent when one started it, and never replaces a run it was given', async () => {
    const own: NodeJS.ProcessEnv = {};
    ownRunUnlessGiven(own);
    const run = await thisRun({});
    expect(own).toEqual(runEnv(run));
    const child: NodeJS.ProcessEnv = { [RUN_PARENT_VARIABLE]: 'a gather' };
    ownRunUnlessGiven(child);
    expect(runOfEnv(child, run.root)).toEqual({ ...run, parent: 'a gather' });
    const given: NodeJS.ProcessEnv = { [RUN_VARIABLE]: 'given' };
    ownRunUnlessGiven(given);
    expect(given).toEqual({ [RUN_VARIABLE]: 'given' });
  });
});
