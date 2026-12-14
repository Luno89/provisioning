import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localCommands } from '@koala/provision';
import { containersOn } from '@koala/provision/testing/containers';
import { imageTagOf } from './release-lab.js';

export const minutesSince = (started: number): number => Math.round((Date.now() - started) / 6000) / 10;

export async function buildAppImage(repo: string, commit: string, log: (line: string) => void): Promise<string> {
  const image = `nowrinkles/app:${imageTagOf(commit)}`;
  const containers = containersOn(localCommands(process.env), { line: log });
  if (await containers.imageThere(image)) {
    log(`${image} is already built`);
    return image;
  }
  const started = Date.now();
  const context = mkdtempSync(join(tmpdir(), `app-image-${imageTagOf(commit)}-`));
  try {
    execFileSync('sh', ['-c', `git -C "${repo}" archive "${commit}" | tar -x -C "${context}"`], { stdio: ['ignore', 'ignore', 'pipe'] });
    execFileSync('bash', [join(repo, 'scripts/root-node/cdktf-bindings.sh'), context], {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, TERRAFORM: join(repo, 'bin/terraform'), CDKTF: join(repo, 'node_modules/.bin/cdktf') },
    });
    await containers.build(image, context, ['--build-arg', 'BUILDKIT_INLINE_CACHE=1']);
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
  log(`built ${image} in ${minutesSince(started)} min`);
  return image;
}
