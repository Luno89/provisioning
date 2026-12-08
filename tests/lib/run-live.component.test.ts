import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const TSX = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));

describe('the wrapper every live suite starts through', () => {
  it('loads as npm run test:<suite> starts it, from the backend\'s folder', () => {
    const loaded = spawnSync(process.execPath, [TSX, '../../tests/lib/run-live.ts'], { cwd: `${REPO}apps/backend`, encoding: 'utf8' });
    expect(loaded.stderr).toBe('');
    expect(loaded.status).toBe(0);
  });
});
