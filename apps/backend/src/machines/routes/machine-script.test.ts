import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { routesInProcess } from '../../platform/testing/routes.js';
import { MachineBundle } from '../services/MachineBundle.js';
import { machineScriptRoute } from './machine-script.js';

let repoRoot: string;

beforeEach(async () => {
  repoRoot = await mkdtemp(path.join(tmpdir(), 'machine-script-'));
  await mkdir(path.join(repoRoot, 'scripts/machine'), { recursive: true });
  await mkdir(path.join(repoRoot, 'scripts/lib'), { recursive: true });
  await writeFile(path.join(repoRoot, 'scripts/machine/machine.sh'), 'url=__KOALA_URL__\n__FETCHED__\nrun\n');
  await writeFile(path.join(repoRoot, 'scripts/lib/fetched.sh'), 'fetched() { :; }');
});

afterEach(async () => {
  await rm(repoRoot, { recursive: true, force: true });
});

describe('/machine.sh on root', () => {
  it('serves the machine installer as a shell script with root\'s address and the fetch helpers filled in', async () => {
    const bundle = new MachineBundle(repoRoot, path.join(repoRoot, 'out'));
    const site = await routesInProcess({ prefix: '/machine.sh', router: () => machineScriptRoute(bundle, 'https://app.koala.example') });
    const answer = await site.get('/machine.sh');
    expect(answer.status).toBe(200);
    expect(String(answer.headers['content-type'])).toContain('text/x-shellscript');
    expect(answer.text).toBe('url=https://app.koala.example\nfetched() { :; }\nrun\n');
  });
});
