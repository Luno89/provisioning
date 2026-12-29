import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { afterTest, dropDoing, keepDoing, RUN_PID, runsDir, testName, type TaskShape } from '../lib/test-runs.js';

declare module 'vitest' {
  interface TaskMeta { sharedSetupMs?: number }
}

const run = process.env[RUN_PID];
const dir = runsDir();
const now = (): number => Math.round(performance.timeOrigin + performance.now());
const setupStarted = new WeakMap<object, number>();

beforeAll(({}, file) => { setupStarted.set(file, performance.now()); });
beforeEach((context) => {
  const file = context.task.file;
  const started = setupStarted.get(file);
  if (started === undefined) return;
  setupStarted.delete(file);
  file.meta.sharedSetupMs = performance.now() - started;
});

if (run) {
  const path = expect.getState().testPath;
  if (path !== undefined) keepDoing(dir, run, { file: '', path, doing: 'loading', since: now() });
  const say = (task: TaskShape, doing: string): void => keepDoing(dir, run, { file: (task.file ?? task).id, ...(path === undefined ? {} : { path }), doing, since: now() });
  beforeAll(({}, file) => say(file as TaskShape, 'beforeAll'));
  beforeEach((context) => say(context.task as TaskShape, testName(context.task as TaskShape)));
  afterEach((context) => say(context.task as TaskShape, afterTest(context.task as TaskShape)));
  afterAll(() => dropDoing(dir, run));
}
