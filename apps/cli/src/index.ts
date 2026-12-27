import os from 'node:os';
import { dependencyFetch } from '@koala/engine-core/http';
import { oneAtATime } from '@koala/engine-core/one-at-a-time';
import { openInBrowser } from './browser.js';
import { settingsFolderOf } from './cli-config.js';
import { run } from './run.js';

process.exitCode = await run(process.argv.slice(2), {
  folder: settingsFolderOf(process.env, os.homedir()),
  rootUrl: process.env.KOALA_ROOT_URL || undefined,
  reach: dependencyFetch,
  alone: oneAtATime,
  now: () => Date.now(),
  say: (line) => { console.log(line); },
  warn: (line) => { console.error(line); },
  openBrowser: openInBrowser,
});
