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
  it('remove an anonymous volume no container uses and an image unused for 72 hours, keeping a named volume and a new image', async () => {
    const label = `koala-sweep-test=${randomUUID()}`;
    labels.push(label);
    const old = await anImage(label, 'long ago');
    const recent = await anImage(label, 'now');
    const anonymous = await docker('volume', 'create', '--label', 'com.docker.volume.anonymous=', '--label', label);
    const named = await docker('volume', 'create', '--label', label, `koala-sweep-test-${randomUUID()}`);
    const onlyOurs = DOCKER_PRUNES.filter((prune) => prune.args[0] !== 'builder').map((prune) => ({ ...prune, args: [...prune.args, '--filter', `label=${label}`] }));

    const said = await pruneDocker(onlyOurs);

    const images = (await docker('images', '-a', '-q', '--no-trunc', '--filter', `label=${label}`)).split('\n').filter(Boolean);
    const volumes = (await docker('volume', 'ls', '-q', '--filter', `label=${label}`)).split('\n').filter(Boolean);
    expect(images).toEqual([recent]);
    expect(images).not.toContain(old);
    expect(volumes).toEqual([named]);
    expect(volumes).not.toContain(anonymous);
    expect(said).toEqual([
      expect.stringMatching(/^Docker's anonymous volumes no container uses: reclaimed \S+$/),
      expect.stringMatching(/^Docker's images no container has used for 72 hours: reclaimed [1-9]\S*$/),
    ]);
  });

  it('says what failed and goes on, never stopping the sweep', async () => {
    const said = await pruneDocker([{ what: 'a prune docker refuses', args: ['volume', 'prune', '-f', '--filter', 'no-such-filter=1'] }, ...DOCKER_PRUNES.filter((prune) => prune.args[0] === 'volume').map((prune) => ({ ...prune, args: [...prune.args, '--filter', `label=koala-sweep-test=${randomUUID()}`] }))]);

    expect(said).toEqual([
      expect.stringMatching(/^a prune docker refuses: docker volume prune -f --filter no-such-filter=1 failed \(exit \d+\): .*invalid filter/),
      'Docker\'s anonymous volumes no container uses: reclaimed 0B',
    ]);
  });
});
