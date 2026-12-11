import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { excerptEnv, scriptExcerpt } from '../coupling/shell-trace.js';
import { executable, scratchFolders } from './script-folders.js';

const UNITS = new URL('../../scripts/root-node/units.sh', import.meta.url).pathname;
const scratch = scratchFolders();

function naming(composeEnv: string, gid: string) {
  const dir = scratch('caddy-group-');
  executable(join(dir, 'getent'), `#!/usr/bin/env bash\n[ "$*" = "group koala" ] && echo "koala:x:${gid}:"\n`);
  return spawnSync('bash', ['-c', scriptExcerpt(UNITS, ['name_koala_group'], `set -euo pipefail\ndie() { echo "$1" >&2; exit 1; }\nname_koala_group '${composeEnv}'\n`)], {
    encoding: 'utf8',
    env: { ...process.env, ...excerptEnv(), PATH: `${dir}:${process.env.PATH}` },
  });
}

describe('the koala group root\'s Caddy makes its admin socket for', () => {
  it('is named in root\'s compose env, once however often units.sh runs, and follows the group\'s id when it changes', () => {
    const composeEnv = join(scratch('caddy-group-env-'), '.env');
    writeFileSync(composeEnv, 'MONGO_ROOT_PASSWORD=kept\n', { mode: 0o600 });
    for (const run of [1, 2]) expect(naming(composeEnv, '977').status, `run ${run}`).toBe(0);
    expect(readFileSync(composeEnv, 'utf8')).toBe('MONGO_ROOT_PASSWORD=kept\nKOALA_GID=977\n');
    expect(naming(composeEnv, '978').status).toBe(0);
    expect(readFileSync(composeEnv, 'utf8')).toBe('MONGO_ROOT_PASSWORD=kept\nKOALA_GID=978\n');
  });

  it('stops naming why when root\'s compose env is not there', () => {
    const ran = naming(join(scratch('caddy-group-none-'), '.env'), '977');
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('bootstrap.sh writes it');
  });
});
