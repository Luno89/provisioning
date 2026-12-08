import { afterEach, describe, expect, it } from 'vitest';
import { removeSteps, runSteps, wipeSteps, type Step } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import type { Dependency } from '../src/dependency.js';
import { stepOf, type WorldContext } from '../src/registry.js';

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
  held(place: Place): Promise<boolean>;
  left(place: Place): boolean;
}

const quiet = { line: () => undefined };

export function dependencyContract<Place extends Record<string, string>>(dependency: Dependency<Place>, harness: ContractHarness<Place>): void {
  describe(`${dependency.title}, as every dependency is`, () => {
    const applied: Step<WorldContext>[] = [];
    afterEach(async () => {
      await removeSteps(applied.splice(0), harness.ctx, memoryReporter());
    });

    async function setUp(): Promise<{ place: Place; step: Step<WorldContext> }> {
      const place = await harness.place();
      const step = dependency.step(place);
      applied.push(step);
      await runSteps([step], harness.ctx, memoryReporter());
      return { place, step };
    }

    it('is set up from nothing, is ready by its own check, and is left alone when set up again', async () => {
      const { place, step } = await setUp();
      expect(await step.check(harness.ctx, quiet)).toEqual({ done: true });
      expect(harness.left(place)).toBe(true);
      await harness.usable(place);
      const again = memoryReporter();
      await runSteps([step], harness.ctx, again);
      expect(again.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
    });

    it('is wiped of one mark\'s alone, then of everything but its own, and its steps make it usable again', async () => {
      const { place, step } = await setUp();
      await harness.write(place, harness.stamped.names);
      const before = await harness.names(place);
      await wipeSteps([step], harness.ctx, memoryReporter(), { mark: harness.stamped.mark });
      expect(await harness.names(place)).toEqual(before.filter((name) => !name.startsWith(harness.stamped.mark)));
      await wipeSteps([step], harness.ctx, memoryReporter(), {});
      expect(await harness.names(place)).toEqual([...harness.own].sort());
      await runSteps([step], harness.ctx, memoryReporter());
      await harness.usable(place);
    });

    it('refuses a wipe scoped by an empty stamp, which would take everything, and takes nothing', async () => {
      const { place, step } = await setUp();
      await harness.write(place, harness.stamped.names);
      const before = await harness.names(place);
      await expect(wipeSteps([step], harness.ctx, memoryReporter(), { mark: '' })).rejects.toThrow(harness.emptyMarkRefused);
      expect(await harness.names(place)).toEqual(before);
    });

    it('is removed, nothing of it left running or on disk, and removed again without fault once absent', async () => {
      const { place, step } = await setUp();
      await removeSteps([step], harness.ctx, memoryReporter());
      expect(await harness.held(place)).toBe(false);
      expect(harness.left(place)).toBe(false);
      await removeSteps([step], harness.ctx, memoryReporter());
      expect(harness.left(place)).toBe(false);
    });

    it('is rebuilt from its recorded place alone and removed by it, as a later run removes what a killed one left', async () => {
      const place = await harness.place();
      const recorded = { description: dependency.id, place: { ...place } };
      const rebuilt = stepOf(recorded);
      applied.push(rebuilt);
      await runSteps([rebuilt], harness.ctx, memoryReporter());
      await harness.usable(place);
      await stepOf(recorded).remove(harness.ctx, quiet);
      expect(await harness.held(place)).toBe(false);
      expect(harness.left(place)).toBe(false);
    });

    it('is removed without fault by its recorded place when nothing of it was ever made', async () => {
      const place = await harness.place();
      await stepOf({ description: dependency.id, place: { ...place } }).remove(harness.ctx, quiet);
      expect(harness.left(place)).toBe(false);
    });
  });
}
