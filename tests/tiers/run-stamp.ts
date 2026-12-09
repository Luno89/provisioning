import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHARED_VARIABLE } from '@koala/engine-core/testing/shared';
import { runOf, TESTS_FOLDER, type TestRun } from '@koala/environments';
import { THIS_CHECKOUT } from '@koala/provision/testing';

export const thisRun = (env: NodeJS.ProcessEnv): Promise<TestRun> => runOf(process.pid, join(env[SHARED_VARIABLE] ?? tmpdir(), TESTS_FOLDER), THIS_CHECKOUT);
