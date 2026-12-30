import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localCommands } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { appImageInputs, appImageOf, heldImages, holdImage, reusedImage, sweepBuiltImages, sweptReport, usedTags, type Marks } from './built-images.js';
import { freshPlaces } from './fresh-places.js';
import { dockerSaid as docker, here } from './processes.js';
import { gatesDir } from './suite-contract.js';
import { until, waiting } from './until.js';

const aPlace = freshPlaces('built-images-');
const mine: string[] = [];
const containers = containersOn(localCommands(process.env));

afterEach(async () => {
  for (const label of mine.splice(0)) {
    for (const name of (await docker('ps', '-a', '--filter', `label=${label}`, '--format', '{{.Names}}')).split('\n').filter(Boolean)) await containers.remove(name);
    const images = (await docker('images', '-a', '-q', '--filter', `label=${label}`)).split('\n').filter(Boolean);
    if (images.length > 0) await docker('rmi', '-f', ...new Set(images));
  }
});

interface World { marks: Marks; label: string; repo: string; head: string; image(made: { tag?: string; key?: string; from?: string }): Promise<string>; there(ref: string): Promise<boolean> }

async function aWorld(): Promise<World> {
  const unique = randomUUID().slice(0, 8);
  const label = `koala-built-test=${unique}`;
  mine.push(label);
  const marks: Marks = { repo: `koala-built-test-${unique}`, builtFrom: `koala.built-from.test-${unique}`, alsoBuiltHere: [] };
  const repo = aPlace();
  const git = async (...args: string[]) => {
    const run = await here.run({ command: 'git', args: ['-C', repo, '-c', 'user.email=b@i', '-c', 'user.name=b', ...args] });
    if (run.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`);
    return run.stdout.trim();
  };
  await git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'Dockerfile'), 'FROM scratch\nCOPY f /f\n');
  writeFileSync(join(repo, '.dockerignore'), '*\n!f\n');
  writeFileSync(join(repo, 'f'), unique);
  await git('add', '-A');
  await git('commit', '-qm', 'an image');
  return {
    marks, label, repo,
    head: await git('rev-parse', 'HEAD'),
    async image({ tag, key, from = 'scratch' }) {
      const dir = aPlace();
      writeFileSync(join(dir, 'f'), randomUUID());
      writeFileSync(join(dir, 'Dockerfile'), `FROM ${from}\nCOPY f /f\n`);
      return (await docker('build', '-q', '--label', label, ...(key === undefined ? [] : ['--label', `${marks.builtFrom}=${key}`]), ...(tag === undefined ? [] : ['-t', tag]), dir)).split('\n').at(-1) ?? '';
    },
    there: async (ref) => (await here.run({ command: 'docker', args: ['image', 'inspect', '-f', '{{.Id}}', ref] })).code === 0,
  };
}

async function aDeadProcess(): Promise<number> {
  const dead = spawn('true');
  await new Promise((done) => dead.once('exit', done));
  return dead.pid!;
}

describe('an image built from the same files', () => {
  it('is found by what it was built from and given the new commit\'s tag, held for the process that asked, and none is found for files nothing was built from', async () => {
    const world = await aWorld();
    const first = `${world.marks.repo}:aaaaaaaaaaaa`;
    const second = `${world.marks.repo}:bbbbbbbbbbbb`;
    const built = await world.image({ tag: first, key: 'the-same-files' });

    expect(await reusedImage(world.repo, second, 'other-files', world.marks)).toBeUndefined();
    expect(await world.there(second)).toBe(false);

    expect(await reusedImage(world.repo, second, 'the-same-files', world.marks)).toEqual({ id: built, tags: [first] });
    expect(await docker('image', 'inspect', '-f', '{{.Id}}', second)).toBe(built);
    expect((await reusedImage(world.repo, second, 'the-same-files', world.marks))?.tags.sort()).toEqual([first, second]);
    expect(heldImages(world.repo, false)).toEqual({ [second]: `process ${process.pid} is using it` });
  });
});

describe('the sweep of the images Koala built here', () => {
  it('removes from Docker only a built image nothing uses, keeping one a stopped container was made from, the head\'s, one built from the head\'s files, one a running process holds and one Koala never built', async () => {
    const world = await aWorld();
    const tagged = (hex: string) => `${world.marks.repo}:${hex.repeat(12)}`;
    await world.image({ tag: tagged('1'), key: 'stale-files' });
    await world.image({ tag: tagged('2'), key: 'ran-files', from: 'alpine:3.20' });
    const ran = `koala-built-test-ran-${world.marks.repo.slice(-8)}`;
    await containers.run(ran, [...throwawayLabel(), '--label', world.label, tagged('2'), 'true']);
    await until('the container made from the image having stopped', async () => ((await containers.status(ran))?.state === 'exited' ? true : waiting('it still runs')), async () => ((await containers.status(ran)) === undefined ? 'the container is gone' : undefined));
    await world.image({ tag: appImageOf(world.head, world.marks) });
    await world.image({ tag: tagged('3'), key: appImageInputs(world.repo, world.head) });
    await world.image({ tag: tagged('4'), key: 'held-files' });
    holdImage(world.repo, tagged('4'));
    await world.image({ tag: tagged('5'), key: 'left-files' });
    const dead = await aDeadProcess();
    holdImage(world.repo, tagged('5'), dead);
    const foreign = `koala-foreign-test-${world.marks.repo.slice(-8)}:1`;
    await world.image({ tag: foreign });
    const nameless = await world.image({ key: 'nameless-files' });

    const swept = await sweepBuiltImages(world.repo, false, world.marks);

    expect(swept.refused).toEqual([]);
    expect(swept.removed.map((one) => one.refs).sort()).toEqual([[tagged('1')], [tagged('5')], [nameless]].sort());
    expect(swept.kept.sort((a, b) => (a.refs[0]! < b.refs[0]! ? -1 : 1))).toEqual([
      { refs: [tagged('2')], why: 'a container was made from it' },
      { refs: [tagged('3')], why: `it is built from the files the head of ${world.repo} is built from` },
      { refs: [tagged('4')], why: `process ${process.pid} is using it` },
      { refs: [appImageOf(world.head, world.marks)], why: `it is the image of the head of ${world.repo}` },
    ].sort((a, b) => (a.refs[0]! < b.refs[0]! ? -1 : 1)));
    expect(await Promise.all([tagged('1'), tagged('5'), nameless].map(world.there))).toEqual([false, false, false]);
    expect(await Promise.all([tagged('2'), tagged('3'), tagged('4'), appImageOf(world.head, world.marks), foreign].map(world.there))).toEqual([true, true, true, true, true]);
    expect(existsSync(join(gatesDir(world.repo), 'image-holds', String(dead)))).toBe(false);
    expect(sweptReport(swept, false).at(-1)).toMatch(/^Docker's images took \S+ and now take \S+; every image that was downloaded is kept$/);
    expect([swept.sizes[tagged('1')], swept.sizes[tagged('3')], swept.sizes[nameless]].every((size) => /^[\d.]+[kMG]?B$/.test(size ?? ''))).toBe(true);
    expect(await usedTags(world.repo, world.marks)).toEqual({ [tagged('4')]: `process ${process.pid} is using it`, [appImageOf(world.head, world.marks)]: `it is the image of the head of ${world.repo}` });
  });

  it('only names what it would remove when asked to remove nothing', async () => {
    const world = await aWorld();
    const stale = `${world.marks.repo}:${'6'.repeat(12)}`;
    await world.image({ tag: stale, key: 'stale-files' });

    const swept = await sweepBuiltImages(world.repo, true, world.marks);

    expect(swept.removed.map((one) => one.refs)).toEqual([[stale]]);
    expect(await world.there(stale)).toBe(true);
  });

  it('refuses to sweep, removing nothing, where it cannot tell what the head\'s image is built from', async () => {
    const world = await aWorld();
    const stale = `${world.marks.repo}:${'7'.repeat(12)}`;
    await world.image({ tag: stale, key: 'stale-files' });
    const run = await here.run({ command: 'git', args: ['-C', world.repo, '-c', 'user.email=b@i', '-c', 'user.name=b', 'rm', '-q', 'Dockerfile'] });
    expect(run.code).toBe(0);
    expect((await here.run({ command: 'git', args: ['-C', world.repo, '-c', 'user.email=b@i', '-c', 'user.name=b', 'commit', '-qm', 'no Dockerfile'] })).code).toBe(0);

    await expect(sweepBuiltImages(world.repo, false, world.marks)).rejects.toThrow('the commit has no Dockerfile, so what its image is built from cannot be told');
    expect(await world.there(stale)).toBe(true);
  });
});
