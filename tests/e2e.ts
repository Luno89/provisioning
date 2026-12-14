import { resolve } from 'node:path';
import { E2E_STEPS, failuresSaid } from './lib/gates.js';
import { minutesSince } from './lib/app-image.js';
import { devStackProblem, git, runSteps } from './lib/gate-runs.js';
import { e2eEnv } from './lib/e2e-env.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');

async function main(): Promise<void> {
  const stack = await devStackProblem(REPO);
  if (stack) throw new Error(stack);
  const commit = git(REPO, ['rev-parse', 'HEAD']);
  const started = Date.now();
  const ran = runSteps(REPO, commit, E2E_STEPS, e2eEnv());
  if (ran.failed.length > 0) throw new Error(failuresSaid(ran.failed, 'this commit soaks'));
  console.log(`\n✓ the e2e tier: ${ran.passed.length} suites in ${minutesSince(started)} min against the dev stack`);
}

main().catch((err: Error) => {
  console.error(`\n✗ e2e: ${err.message}`);
  process.exit(1);
});
