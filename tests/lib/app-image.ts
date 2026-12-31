import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localCommands } from '@koala/provision';
import { containersOn } from '@koala/provision/testing/containers';
import { roomForImageBuild } from '../tiers/room.js';
import { sweepBuildCacheLines } from './build-cache.js';
import { appImageInputs, appImageOf, BUILT_FROM, reusedImage, reusedSaid } from './built-images.js';
import { sweepParts } from './leftovers-sweep.js';
import { imageTagOf } from './release-lab.js';

export const minutesSince = (started: number): number => Math.round((Date.now() - started) / 6000) / 10;

export const imageBuildArgs = (label: string, inputs: string): string[] => ['--build-arg', 'BUILDKIT_INLINE_CACHE=1', '--label', `${label}=${inputs}`];

export async function builtImage(repo: string, image: string, context: string, args: readonly string[], log: (line: string) => void, room: () => Promise<void> = roomForImageBuild): Promise<void> {
  await room();
  await containersOn(localCommands(process.env), { line: log }).build(image, context, args);
  for (const line of (await sweepParts([{ what: 'the build steps this build replaced', sweep: () => sweepBuildCacheLines(repo, false) }])).lines) log(line);
}

export async function buildAppImage(repo: string, commit: string, log: (line: string) => void): Promise<string> {
  const image = appImageOf(commit);
  const inputs = appImageInputs(repo, commit);
  const reused = await reusedImage(repo, image, inputs);
  if (reused) {
    log(reusedSaid(image, inputs, reused));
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
    await builtImage(repo, image, context, ['-q', ...imageBuildArgs(BUILT_FROM, inputs)], log);
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
  log(`built ${image} in ${minutesSince(started)} min: no image here was built from these files (inputs ${inputs.slice(0, 12)})`);
  return image;
}
