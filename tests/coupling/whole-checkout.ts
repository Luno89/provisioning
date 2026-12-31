import { LEDGER_FILES } from '../lib/gates.js';
import { everyPathOf, type Change } from './impact.js';

export interface ReadsCheckout { test: string; reads: string }

export const WHOLE_CHECKOUT: readonly ReadsCheckout[] = [
  { test: 'tests/alignment/trace.component.test.ts', reads: 'the whole code graph and the text of its files' },
  { test: 'tests/alignment/v1-flows.integration.test.ts', reads: 'every tracked path, and what the screens the flows name export' },
  { test: 'tests/copies/markers.component.test.ts', reads: 'every TypeScript file of apps, packages and tests' },
  { test: 'tests/coupling/ends.component.test.ts', reads: 'the whole code graph' },
  { test: 'tests/coupling/flows.component.test.ts', reads: 'the whole code graph, drawn as the flow maps' },
  { test: 'tests/coupling/presence-ends.component.test.ts', reads: 'the whole code graph' },
  { test: 'tests/coupling/shell-trace.integration.test.ts', reads: 'every tracked test file' },
  { test: 'tests/lib/bootstrap-inputs.component.test.ts', reads: 'every tracked path, and all that root\'s bootstrap and image are built from' },
  { test: 'tests/lib/dependency-images.component.test.ts', reads: 'every compose file at the root, and the folders its images are built from' },
  { test: 'tests/lib/k3s-mirror.integration.test.ts', reads: 'every live suite' },
  { test: 'tests/lib/pins.integration.test.ts', reads: 'every tracked file' },
  { test: 'tests/lib/runners-apart.component.test.ts', reads: 'every live suite and all it imports' },
  { test: 'tests/tiers/setup-names.component.test.ts', reads: 'every workspace\'s vitest config and the setups it names' },
  { test: 'apps/backend/src/frontend-routes.integration.test.ts', reads: 'the whole frontend source and the whole backend program' },
  { test: 'apps/backend/src/worker-activities.component.test.ts', reads: 'the whole backend and frontend source' },
  { test: 'apps/backend/src/workflows/bundle.component.test.ts', reads: 'every module the workflows bundle' },
  { test: 'apps/backend/src/machines/routes/machines.integration.test.ts', reads: 'every module the machine agent bundles, built by its real build' },
  { test: 'apps/backend/src/machines/services/MachineBundle.integration.test.ts', reads: 'every module the machine agent bundles, built by its real build' },
  { test: 'apps/local-agent/scripts/machine-lock.integration.test.mjs', reads: 'every module the machine agent bundles, built by its real build' },
];

export function wholeCheckoutIn(planned: readonly string[], named: readonly ReadsCheckout[] = WHOLE_CHECKOUT): string[] {
  const tests = named.map(({ test }) => test);
  const missing = tests.filter((test) => !planned.includes(test));
  if (missing.length > 0) throw new Error(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} named in tests/coupling/whole-checkout.ts as reading the whole checkout, and ${missing.length === 1 ? 'is no tier test file' : 'are no tier test files'} now`);
  return tests;
}

export const changesCheckout = (change: Change): boolean => everyPathOf(change).some((path) => !LEDGER_FILES.includes(path));
