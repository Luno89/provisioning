import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAILED_NAMES, ROOT } from './artifacts.js';
import type { ReachedWorld } from './reached.js';
import { run, runKeepingProofs, type Checkout } from './rerun.js';
import { refuseWithoutRoom } from '../tiers/room.js';

const FAILED_FILE = /^(\S+\.test\.(?:ts|tsx|mjs))(?: > |: )/;

export const failedFilesIn = (names: string): string[] =>
  [...new Set(names.split('\n').flatMap((line) => FAILED_FILE.exec(line)?.[1] ?? []))];

export function reachedWorld(changed: ReadonlySet<string>, checkout?: Checkout): ReachedWorld {
  const place = mkdtempSync(join(tmpdir(), 'koala-reached-'));
  process.once('exit', () => { rmSync(place, { recursive: true, force: true }); });
  const names = join(place, 'failed');
  process.env[FAILED_NAMES] = names;
  return {
    files: async (layer, files) => {
      if (layer === 'unit' && !run('npm', ['run', '-s', 'test:bats-tools'])) return false;
      if (layer === 'integration') refuseWithoutRoom(ROOT);
      return runKeepingProofs(files, changed, checkout);
    },
    whole: (layer) => run('npm', ['run', `test:${layer}`]),
    failed: () => (existsSync(names) ? failedFilesIn(readFileSync(names, 'utf8')) : []),
    say: (line) => console.log(line),
  };
}
