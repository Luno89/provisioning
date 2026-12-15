import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordedRun, vitestIn } from './inner-run.js';

const FIXTURE = join(import.meta.dirname, 'fixture-leaves');
const LAYER_FIXTURE = join(import.meta.dirname, 'fixture-leaves-layer');

const running = (pid: number): boolean => {
  const stat = `/proc/${pid}/stat`;
  if (!existsSync(stat)) return false;
  const text = readFileSync(stat, 'utf8');
  return text.slice(text.lastIndexOf(')') + 2, text.lastIndexOf(')') + 3) !== 'Z';
};

const fixtureArgs = (fixture: string): string[] => ['run', '--config', join(fixture, 'vitest.config.ts'), '--root', fixture];

describe('a test file that leaves a program of its own running', () => {
  it('fails, naming each program it left after its own afterAll ran, and none of them outlives it', async () => {
    const run = await vitestIn(FIXTURE, { CI: '1', FORCE_COLOR: '0' }, fixtureArgs(FIXTURE));
    const said = `${run.stdout}${run.stderr}`;
    expect(run.code, said).toBe(1);
    const left = Number(/this file left 1 program of its own running after its last afterAll, now killed: (\d+) sleep 600/.exec(said)?.[1]);
    expect(left, said).toBeGreaterThan(0);
    expect(said, 'the program its afterAll ended is not named').not.toMatch(/sleep 601/);
    expect(running(left), `sleep ${left} outlived its run`).toBe(false);
  });
});

describe('a program of the layer\'s own dependency, started by its setup inside a file\'s run and left running', () => {
  it('is the setup\'s failure, not the file\'s, unless the file left one of its own beside it, and none of them outlives the run', async () => {
    const { said, code, failures } = await recordedRun(LAYER_FIXTURE, { CI: '1', FORCE_COLOR: '0' }, fixtureArgs(LAYER_FIXTURE));
    expect(code, said).toBe(1);
    expect(Object.keys(failures).sort(), said).toEqual(['setup: tests/tiers/fixture-leaves-layer component', 'tests/tiers/fixture-leaves-layer/own.leaves.ts']);
    const setup = failures['setup: tests/tiers/fixture-leaves-layer component']?.[0]?.why ?? '';
    expect(setup).toMatch(/^tests\/tiers\/fixture-leaves-layer\/layer\.leaves\.ts: the layer's setup left 1 program of the layer's own dependency running in this file's run, now killed: \d+ \S+node -e .* --dbpath \S+\/mongo-component$/m);
    const own = failures['tests/tiers/fixture-leaves-layer/own.leaves.ts']?.[0]?.why ?? '';
    expect(own).toMatch(/^this file left 1 program of its own running after its last afterAll, now killed: \d+ sleep 602; the layer's setup left 1 program of the layer's own dependency running beside it, also killed: \d+ \S+node -e .* --dbpath \S+\/mongo-component$/m);
    const left = [...`${setup}\n${own}`.matchAll(/killed: (\d+)/g)].map((found) => Number(found[1]));
    expect(left).toHaveLength(3);
    for (const pid of left) expect(running(pid), `${pid} outlived its run`).toBe(false);
  });
});
