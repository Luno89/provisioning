import type { TestModule } from 'vitest/node';

const CUT = Symbol.for('koala.runCutShort');

type Holder = Record<typeof CUT, ReadonlySet<string> | undefined>;

const holder = globalThis as unknown as Holder;

const AT_A_LINE = /\.(ts|tsx|mjs):\d+$/;

export const cutRunAfter = (ended: ReadonlySet<string>): void => { holder[CUT] = ended; };

export const runIsCut = (): boolean => holder[CUT] !== undefined;

export const wasCut = (module: TestModule): boolean => holder[CUT] !== undefined && !holder[CUT].has(module.id);

export function passedWhole(modules: ReadonlyArray<TestModule>, args: readonly string[] = process.argv): TestModule[] {
  if (args.some((arg) => AT_A_LINE.test(arg))) return [];
  return modules.filter((module) => module.state() === 'passed' && !wasCut(module) && module.project.vitest.config.testNamePattern === undefined);
}
