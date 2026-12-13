import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IDENTITY_OPEN } from '../../apps/backend/src/instances/index.js';
import { ROOT_REACHED_AT } from './lab-root.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const git = (...args: string[]) => execFileSync('git', args, { cwd: CHECKOUT, encoding: 'utf8' });
const lastRelease = git('describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD').trim();
const IDENTITY = '/api/identity';

describe('a machine VM reaching the lab root', () => {
  it('asks root only what every release since the last one answers to anyone, so a rehearsal whose root runs an older release reaches it', () => {
    expect(ROOT_REACHED_AT.startsWith(`${IDENTITY}/`)).toBe(true);
    const route = ROOT_REACHED_AT.slice(IDENTITY.length);
    expect(IDENTITY_OPEN).toContain(route);
    const open = /IDENTITY_OPEN[^=]*=\s*\[([^\]]*)\]/.exec(git('show', `${lastRelease}:apps/backend/src/instances/routes/identity.ts`))?.[1] ?? '';
    expect(open).toContain(`'${route}'`);
    expect(git('show', `${lastRelease}:apps/backend/src/instances/wiring/instances.ts`)).toContain(`app.use('${IDENTITY}'`);
  });
});
