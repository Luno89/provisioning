import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function provenInstallable(dir) {
  const cache = await mkdtemp(path.join(os.tmpdir(), 'machine-install-cache-'));
  try {
    await run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', '--dry-run', '--offline', '--loglevel=error', '--cache', cache], { cwd: dir });
  } catch (failed) {
    throw new Error(`the machine agent's bundle would not install with npm ci from its own lockfile: ${failed.stderr || failed.message}`);
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
}
