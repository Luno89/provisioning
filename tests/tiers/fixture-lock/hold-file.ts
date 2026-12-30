import { mkdirSync, rmdirSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { locked } from '../../lib/file-lock.js';

const [lock = '', inside] = process.argv.slice(2);

const alone = async (folder: string): Promise<void> => {
  mkdirSync(folder);
  for (let turn = 0; turn < 200; turn += 1) await setImmediate();
  rmdirSync(folder);
};

const untilTold = async (): Promise<void> => {
  console.log('holding');
  for await (const _ of process.stdin);
};

await locked(lock, 'the cache', () => (inside === undefined ? untilTold() : alone(inside)));
