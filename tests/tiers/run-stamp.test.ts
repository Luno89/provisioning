import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEnv, runOfEnv, TESTS_FOLDER } from '@koala/environments';
import { THIS_CHECKOUT } from '@koala/provision/testing';
import { describe, expect, it } from 'vitest';
import { thisRun } from './run-stamp.js';

describe('the run a tier runner or the gather starts', () => {
  it('is this process in this checkout, under the shared folder when one is named and the system\'s otherwise', async () => {
    const run = await thisRun({});
    expect(run).toMatchObject({ root: join(tmpdir(), TESTS_FOLDER), checkout: THIS_CHECKOUT, pid: process.pid });
    expect(runOfEnv(runEnv(run), run.root)).toEqual(run);
    expect((await thisRun({ KOALA_TEST_SHARED: '/shared' })).root).toBe(join('/shared', TESTS_FOLDER));
  });
});
