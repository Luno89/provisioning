import { spawn } from 'node:child_process';
import { afterAll, inject } from 'vitest';

afterAll(() => {
  const { dbPath } = (inject as (key: string) => { dbPath: string })('mongoPlace');
  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)', '--', '--dbpath', dbPath], { stdio: 'ignore' }).unref();
});
