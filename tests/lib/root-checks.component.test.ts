import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';

const CHECKS = resolve(import.meta.dirname, '..', '..', 'scripts', 'root-node', 'checks.sh');

describe('the checks root runs on a release before it restarts onto it', () => {
  const folder = freshPlaces('root-checks-');

  const run = (failing?: string) => {
    const dir = folder();
    const calls = join(dir, 'calls');
    writeFileSync(calls, '');
    const npm = join(dir, 'npm');
    writeFileSync(npm, `#!/bin/sh\necho "$* | $NODE_OPTIONS" >> ${calls}\n[ "$2" = "${failing ?? ''}" ] && exit 1\nexit 0\n`);
    chmodSync(npm, 0o755);
    const ran = spawnSync('bash', [CHECKS], { cwd: dir, env: { PATH: `${dir}:/usr/bin:/bin` }, encoding: 'utf8' });
    return { code: ran.status, calls: readFileSync(calls, 'utf8').trim().split('\n') };
  };

  it('builds, typechecks and lints with the heap ship ran them with, whatever the host\'s memory makes Node\'s own limit', () => {
    expect(run()).toEqual({ code: 0, calls: [
      'run build --silent | --max-old-space-size=4096',
      'run typecheck --silent | --max-old-space-size=4096',
      'run lint --silent | --max-old-space-size=4096',
    ] });
  });

  it('fails, running nothing after it, when a check fails', () => {
    const { code, calls } = run('typecheck');
    expect(code).not.toBe(0);
    expect(calls).toEqual(['run build --silent | --max-old-space-size=4096', 'run typecheck --silent | --max-old-space-size=4096']);
  });
});
