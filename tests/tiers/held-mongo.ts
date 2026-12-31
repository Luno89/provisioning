import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { alive } from '@koala/environments';
import { TEST_SWEEP_ROOT_VARIABLE } from '@koala/environments/run';
import { untilFileSays } from '@koala/environments/testing/watch-file';
import { innerRunEnv } from './inner-run.js';
import { SWEEP_CHECKOUT, sweepFixture, TSX } from './sweep-fixtures.js';

export interface HeldMongo { owner: number; mongod: number; dbPath: string; folder: string }

export async function aRunHoldingAMongo(place: string): Promise<{ root: string; disk: string; held: HeldMongo; ownerEnded: Promise<string> }> {
  const [root, disk, said] = [join(place, 'koala-tests'), join(place, 'disk'), join(place, 'said', 'held.json')];
  mkdirSync(join(place, 'said'));
  const owner = spawn(TSX, [sweepFixture('holds-a-mongo.ts'), root, disk, said], { cwd: SWEEP_CHECKOUT, env: { ...process.env, ...innerRunEnv({ [TEST_SWEEP_ROOT_VARIABLE]: root }) }, stdio: 'inherit' });
  const ownerEnded = new Promise<string>((done) => owner.once('exit', (code, signal) => done(`the run holding the Mongo ended (${code ?? signal ?? 'unknown'})`)));
  await untilFileSays(said, /mongod/, ownerEnded);
  return { root, disk, held: JSON.parse(await readFile(said, 'utf8')) as HeldMongo, ownerEnded };
}

export const whatIsLeftOf = async (held: HeldMongo): Promise<{ mongod: boolean; dbPath: boolean; folder: boolean }> =>
  ({ mongod: await alive(held.mongod), dbPath: existsSync(held.dbPath), folder: existsSync(held.folder) });
