import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { removeSteps, runSteps, wipeSteps, type Step } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { recordOf, type Dependency } from '../src/dependency.js';
import { stepOf, type WorldContext } from '../src/registry.js';
import { alive } from '../src/run.js';

export interface Stamped {
  mark: string;
  names: readonly string[];
}

export interface ContractHarness<Place extends Record<string, string>> {
  ctx: WorldContext;
  place(): Promise<Place>;
  own: readonly string[];
  stamped: Stamped;
  emptyMarkRefused: string;
  write(place: Place, names: readonly string[]): Promise<void>;
  names(place: Place): Promise<string[]>;
  usable(place: Place): Promise<void>;
  pid(place: Place): Promise<number | undefined>;
  ports(place: Place): number[];
  left(place: Place): boolean;
}

const quiet = { line: () => undefined };

const answerOf = (port: number): Promise<string> => new Promise((done) => {
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); done('connected'); });
  socket.once('error', (err: NodeJS.ErrnoException) => done(err.code ?? err.message));
});

export function dependencyContract<Place extends Record<string, string>>(dependency: Dependency<Place>, harness: ContractHarness<Place>): void {
  describe(`${dependency.title}, as every dependency is`, () => {
    const applied: Step<WorldContext>[] = [];
    afterEach(async () => {
      await removeSteps(applied.splice(0), harness.ctx, memoryReporter());
    });

    async function setUp(): Promise<{ place: Place; step: Step<WorldContext>; pid: number }> {
      const place = await harness.place();
      const step = dependency.step(place);
      applied.push(step);
      await runSteps([step], harness.ctx, memoryReporter());
      const pid = await harness.pid(place);
      if (pid === undefined) throw new Error(`${dependency.title} was set up at ${JSON.stringify(place)}, and nothing runs for it`);
      return { place, step, pid };
    }

    async function expectGone(place: Place, pid: number): Promise<void> {
      expect(await alive(pid)).toBe(false);
      for (const port of harness.ports(place)) expect(await answerOf(port)).toBe('ECONNREFUSED');
      expect(harness.left(place)).toBe(false);
    }

    it('names every key its place lacks', async () => {
      const keys = Object.keys(await harness.place());
      expect(keys.length).toBeGreaterThan(0);
      let refused = '';
      try {
        dependency.placeOf({});
      } catch (err) {
        refused = err instanceof Error ? err.message : String(err);
      }
      for (const key of keys) expect(refused).toContain(key);
    });

    it('is set up from nothing, is ready by its own check, runs, and is left alone when set up again', async () => {
      const { place, step, pid } = await setUp();
      expect(await step.check(harness.ctx, quiet)).toEqual({ done: true });
      expect(await alive(pid)).toBe(true);
      expect(harness.left(place)).toBe(true);
      await harness.usable(place);
      const again = memoryReporter();
      await runSteps([step], harness.ctx, again);
      expect(again.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
    });

    it('is wiped of one mark\'s alone, then of everything but its own, and is still running and usable with nothing set up again', async () => {
      const { place, step, pid } = await setUp();
      const { mark, names } = harness.stamped;
      expect(names.some((name) => name.startsWith(mark))).toBe(true);
      expect(names.some((name) => !name.startsWith(mark))).toBe(true);
      await harness.write(place, names);
      const before = await harness.names(place);
      expect(before).toEqual(expect.arrayContaining([...names]));
      await wipeSteps([step], harness.ctx, memoryReporter(), { mark });
      expect(await harness.names(place)).toEqual(before.filter((name) => !name.startsWith(mark)));
      await wipeSteps([step], harness.ctx, memoryReporter(), {});
      expect(await harness.names(place)).toEqual([...harness.own].sort());
      expect(await alive(pid)).toBe(true);
      await harness.usable(place);
    });

    it('refuses a wipe scoped by an empty stamp, which would take everything, and takes nothing', async () => {
      const { place, step } = await setUp();
      await harness.write(place, harness.stamped.names);
      const before = await harness.names(place);
      await expect(wipeSteps([step], harness.ctx, memoryReporter(), { mark: '' })).rejects.toThrow(harness.emptyMarkRefused);
      expect(await harness.names(place)).toEqual(before);
    });

    it('is removed, the process it started gone, its addresses refusing and nothing left on disk, and removed again without fault once absent', async () => {
      const { place, step, pid } = await setUp();
      await removeSteps([step], harness.ctx, memoryReporter());
      await expectGone(place, pid);
      await removeSteps([step], harness.ctx, memoryReporter());
      expect(harness.left(place)).toBe(false);
    });

    it('is rebuilt from its recorded place alone and removed by it, as a later run removes what a killed one left', async () => {
      const place = await harness.place();
      const recorded = recordOf(dependency, { ...place });
      const rebuilt = await stepOf(recorded);
      applied.push(rebuilt);
      await runSteps([rebuilt], harness.ctx, memoryReporter());
      await harness.usable(place);
      const pid = await harness.pid(place);
      expect(pid).toBeDefined();
      await (await stepOf(recorded)).remove(harness.ctx, quiet);
      await expectGone(place, pid!);
    });

    it('is removed without fault by its recorded place when nothing of it was ever made', async () => {
      const place = await harness.place();
      await (await stepOf(recordOf(dependency, { ...place }))).remove(harness.ctx, quiet);
      expect(harness.left(place)).toBe(false);
    });
  });
}
