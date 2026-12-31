import { describe, expect, it } from 'vitest';
import { LEDGER_FILES } from '../lib/gates.js';
import { site, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { reachedSaid, type Change, type ShellReaders } from './impact.js';
import { rerunOver, type Planning } from './rerun.js';
import { wholeCheckoutIn, type ReadsCheckout } from './whole-checkout.js';

const LIB = 'apps/backend/src/a/lib.ts';
const CALLS = 'apps/backend/src/a/lib.test.ts';
const PINS = 'tests/lib/images.integration.test.ts';
const FLOWS = 'tests/coupling/maps.component.test.ts';
const named: readonly ReadsCheckout[] = [{ test: PINS, reads: 'every tracked file' }, { test: FLOWS, reads: 'the whole code graph' }];

const graph: Graph = {
  units: {
    lib: unit('lib', LIB, 'lib', { line: 1, ends: { line: 9, column: 1 } }),
    calls: unit('calls', CALLS, 'a', { line: 1, ends: { line: 9, column: 1 }, inTest: true }),
  },
  edges: [{ from: 'calls', site: site(CALLS, 2), to: ['lib'], through: 'call' }],
  unresolved: [], unmatched: [], records: [],
};
const none: Change = { whole: [], lines: {}, removedAfter: {} };
const shell: ShellReaders = { referencing: () => [], read: () => '', importers: () => [], naming: () => [], using: () => none, configured: () => [] };
const planned = [CALLS, PINS, FLOWS];
const planning: Planning = { graph, planned, tierFiles: planned, shell };
const files = (change: Change, failed: string[] = []) => {
  const plan = rerunOver(planning, change, failed, named);
  if (plan.full) throw new Error(plan.because);
  return plan.files;
};

describe('the tests that read the whole checkout, in the plan ship runs', () => {
  it('run beside what the change reaches, and are said apart from it', () => {
    const plan = rerunOver(planning, { ...none, lines: { [LIB]: [[2, 2]] } }, [], named);
    expect(plan).toMatchObject({ full: false, files: [CALLS, FLOWS, PINS], of: 3, wholeCheckout: [PINS, FLOWS] });
    expect(plan.full ? [] : reachedSaid(plan)).toContain('  2 test files read the whole checkout, so any change runs them');
  });

  it('run for a change nothing else reaches: a document, a file only gone, and a config the tiers do not read', () => {
    expect(files({ ...none, whole: ['docs/runbook.md'] })).toEqual([FLOWS, PINS]);
    expect(files({ ...none, gone: ['docs/runbook.md'] })).toEqual([FLOWS, PINS]);
    expect(files({ ...none, whole: ['.vscode/settings.json'] })).toEqual([FLOWS, PINS]);
  });

  it('do not run when nothing changed, or nothing but the ledgers ship writes itself', () => {
    expect(files(none)).toEqual([]);
    expect(files({ ...none, whole: LEDGER_FILES })).toEqual([]);
    expect(files(none, [CALLS])).toEqual([CALLS]);
  });

  it('are refused by name when one of them is no test file any more, whatever changed', () => {
    const moved = { test: 'tests/lib/moved.integration.test.ts', reads: 'every tracked file' };
    const refused = 'tests/lib/moved.integration.test.ts is named in tests/coupling/whole-checkout.ts as reading the whole checkout, and is no tier test file now';
    expect(() => wholeCheckoutIn(planned, [...named, moved])).toThrow(refused);
    expect(() => rerunOver(planning, none, [], [...named, moved])).toThrow(refused);
  });
});
