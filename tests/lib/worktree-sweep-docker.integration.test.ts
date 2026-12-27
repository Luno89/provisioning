import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { here } from './processes.js';
import { DOCKER_PRUNES, pruneDocker } from './worktree-sweep.js';

const aPlace = freshPlaces('worktree-sweep-docker-');
const labels: string[] = [];

async function docker(...args: string[]): Promise<string> {
  const run = await here.run({ command: 'docker', args });
  if (run.code !== 0) throw new Error(`docker ${args.join(' ')} failed: ${run.stderr}`);
  return run.stdout.trim();
}

afterEach(async () => {
  for (const label of labels.splice(0)) {
    const images = (await docker('images', '-a', '-q', '--filter', `label=${label}`)).split('\n').filter(Boolean);
    if (images.length > 0) await docker('rmi', '-f', ...new Set(images));
    const volumes = (await docker('volume', 'ls', '-q', '--filter', `label=${label}`)).split('\n').filter(Boolean);
    if (volumes.length > 0) await docker('volume', 'rm', ...volumes);
  }
});

async function anImage(label: string, created: 'long ago' | 'now'): Promise<string> {
  const dir = aPlace();
  writeFileSync(join(dir, 'f'), randomUUID());
  writeFileSync(join(dir, 'Dockerfile'), 'FROM scratch\nCOPY f /f\n');
  const epoch = created === 'long ago' ? ['--build-arg', 'SOURCE_DATE_EPOCH=0'] : [];
  return (await docker('build', '-q', ...epoch, '--label', label, dir)).split('\n').at(-1) ?? '';
}

describe('the sweep\'s Docker prunes', () => {
  it('clear build cache alone, so an image and a volume of anyone\'s on this computer are never taken', async () => {
    const label = `koala-sweep-test=${randomUUID()}`;
    labels.push(label);
    const old = await anImage(label, 'long ago');
    const anonymous = await docker('volume', 'create', '--label', 'com.docker.volume.anonymous=', '--label', label);

    expect(DOCKER_PRUNES.map((prune) => prune.args)).toEqual([['builder', 'prune', '-f']]);
    const said = await pruneDocker(DOCKER_PRUNES);

    expect((await docker('images', '-a', '-q', '--no-trunc', '--filter', `label=${label}`)).split('\n').filter(Boolean)).toEqual([old]);
    expect((await docker('volume', 'ls', '-q', '--filter', `label=${label}`)).split('\n').filter(Boolean)).toEqual([anonymous]);
    expect(said).toEqual([expect.stringMatching(/^Docker's build cache: reclaimed \S+$/)]);
  });

  it('says what failed and goes on, never stopping the sweep', async () => {
    const said = await pruneDocker([{ what: 'a prune docker refuses', args: ['volume', 'prune', '-f', '--filter', 'no-such-filter=1'] }, { what: 'the volumes of a label nothing has', args: ['volume', 'prune', '-f', '--filter', `label=koala-sweep-test=${randomUUID()}`] }]);

    expect(said).toEqual([
      expect.stringMatching(/^a prune docker refuses: docker volume prune -f --filter no-such-filter=1 failed \(exit \d+\): .*invalid filter/),
      'the volumes of a label nothing has: reclaimed 0B',
    ]);
  });
});
