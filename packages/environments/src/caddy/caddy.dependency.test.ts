import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localCommands, runSteps, wipeSteps } from '@koala/provision';
import { memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { dependencyContract } from '../../testing/dependency-contract.js';
import { caddyHostsServed, testCaddyPlace } from '../../testing/caddy-place.js';
import { pinnedImage } from '../../testing/pinned-image.js';
import { scratch } from '../../testing/scratch.js';
import type { WorldContext } from '../registry.js';
import { caddy, caddyAdminAnswer, loadCaddyfile, ROOT_CADDY_ADMIN_SOCKET, type CaddyPlace } from './caddy.js';

const ctx: WorldContext = { commands: localCommands(process.env) };
const { folder } = scratch('kc-', ctx);

const adminOf = (place: CaddyPlace) => ({ socket: join(place.folder, 'admin', 'admin.sock') });

const WIPED = '.wiped.test';

async function served(place: CaddyPlace): Promise<string[]> {
  return caddyHostsServed(adminOf(place), WIPED);
}

async function reload(place: CaddyPlace): Promise<void> {
  const answer = await loadCaddyfile(adminOf(place), await readFile(join(place.folder, 'Caddyfile'), 'utf8'));
  expect(answer.status, answer.body).toBe(200);
}

const pidOf = async (name: string): Promise<number | undefined> => {
  const found = await ctx.commands.run({ command: 'docker', args: ['inspect', '-f', '{{.State.Pid}}', name], accept: [0, 1] }, { line: () => undefined });
  const pid = Number(found.stdout.trim());
  return found.code === 0 && pid > 0 ? pid : undefined;
};

dependencyContract(caddy, {
  ctx,
  place: async (lives) => testCaddyPlace(join(await folder(lives), 'caddy')),
  own: [],
  stamped: { mark: 'k0000aaaa', names: ['k0000aaaa-one', 'k0000aaaa-two', 'k1111bbbb-other', 'plain'] },
  emptyMarkRefused: 'a wipe scoped by an empty stamp would remove every route; name the stamp, or no scope to wipe everything',
  write: async (place, names) => {
    for (const name of names) await writeFile(join(place.folder, 'apps', `${name}.caddy`), `http://${name}${WIPED} {\n\trespond "${name}"\n}\n`);
    await reload(place);
  },
  names: async (place) => (await served(place)).map((host) => host.slice(0, -WIPED.length)),
  usable: async (place) => {
    expect((await caddyAdminAnswer(adminOf(place), 'GET', '/config/admin/listen')).body.trim()).toBe(JSON.stringify(ROOT_CADDY_ADMIN_SOCKET));
    await writeFile(join(place.folder, 'apps', `after${WIPED}.caddy`), `http://after${WIPED} {\n\trespond "after"\n}\n`);
    await reload(place);
    expect(await served(place)).toContain(`after${WIPED}`);
  },
  pid: (place) => pidOf(place.name),
  ports: () => [],
  left: (place) => existsSync(place.folder),
});

describe('root\'s Caddy run as a container for a test layer, by the step root\'s Caddy is', () => {
  it('runs the very image production pins, so a proof against it holds for production', async () => {
    const place = testCaddyPlace(join(await folder(), 'caddy'));
    const step = caddy.step(place);
    try {
      await runSteps([step], ctx, memoryReporter());
      const image = (await ctx.commands.run({ command: 'docker', args: ['inspect', '-f', '{{.Config.Image}}', place.name] }, { line: () => undefined })).stdout.trim();
      expect(image).toBe(pinnedImage('ghcr.io/luno89/nowrinkles/caddy'));
    } finally {
      await step.remove(ctx, { line: () => undefined });
    }
  });

  it('says in its report what an unscoped wipe took: every person\'s route, and the base config put back', async () => {
    const place = testCaddyPlace(join(await folder(), 'caddy'));
    const step = caddy.step(place);
    try {
      await runSteps([step], ctx, memoryReporter());
      await writeFile(join(place.folder, 'apps', `one${WIPED}.caddy`), `http://one${WIPED} {\n\trespond "one"\n}\n`);
      const reporter = memoryReporter();
      await wipeSteps([step], ctx, reporter, {});
      expect(reporter.linesOf('caddy')).toEqual([`removed every person's route and reloaded the base config (${join(place.folder, 'apps', `one${WIPED}.caddy`)})`]);
    } finally {
      await step.remove(ctx, { line: () => undefined });
    }
  });

  it('fails at once when Caddy exits on a Caddyfile it cannot adapt, saying what it said and removing nothing it left', async () => {
    const dir = await folder();
    await mkdir(dir, { recursive: true });
    const bad = join(dir, 'bad.Caddyfile');
    await writeFile(bad, '{\n\tno_such_option\n}\n');
    const place = testCaddyPlace(join(dir, 'caddy'), { caddyfile: bad });
    const step = caddy.step(place);
    try {
      const failure = await stepFailureOf(runSteps([step], ctx, memoryReporter()));
      expect(failure.stepId).toBe('caddy');
      expect(failure.why).toMatch(new RegExp(`^Caddy, answering on its admin API to answer: ${place.name} exited with 1`));
      expect(failure.tail.join('\n')).toContain('no_such_option');
    } finally {
      await step.remove(ctx, { line: () => undefined });
    }
    expect(await readdir(dir)).not.toContain('caddy');
  });
});
