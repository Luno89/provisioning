import { describe, expect, it } from 'vitest';
import { ROOT } from '../coupling/artifacts.js';
import { GATED_STEPS, RUNNERS, suiteFileOf } from './gates.js';
import { importsOf } from './imports.js';

describe('the live suites, apart from the runners that run them', () => {
  it('imports no runner file, so a runner change runs only its canaries and a suite reruns only for what it runs', () => {
    const suites = GATED_STEPS.flatMap((step) => suiteFileOf(step.script) ?? []);
    expect(suites.length).toBeGreaterThan(0);
    const found = Object.fromEntries(suites.map((suite) => [suite, importsOf(ROOT, suite).filter((file) => RUNNERS.includes(file))]));
    expect(found).toEqual(Object.fromEntries(suites.map((suite) => [suite, []])));
  });
});
