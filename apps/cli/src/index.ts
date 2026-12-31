import os from 'node:os';
import { dependencyFetch } from '@koala/engine-core/http';
import { oneAtATime } from '@koala/engine-core/one-at-a-time';
import { askedAtTerminal } from './asking.js';
import { openInBrowser } from './browser.js';
import { settingsFolderOf } from './cli-config.js';
import { run, STOPPED } from './run.js';
import { stoppedByPerson } from './stopping.js';

const ended = await run(process.argv.slice(2), {
  folder: settingsFolderOf(process.env, os.homedir()),
  rootUrl: process.env.KOALA_ROOT_URL || undefined,
  reach: dependencyFetch,
  alone: oneAtATime,
  now: () => Date.now(),
  say: (line) => { console.log(line); },
  warn: (line) => { console.error(line); },
  ask: askedAtTerminal(process.stdin, process.stderr),
  openBrowser: openInBrowser,
  stoppable: stoppedByPerson,
});

process.exitCode = ended;
if (ended === STOPPED) process.exit();
