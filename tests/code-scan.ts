import { resolve } from 'node:path';
import { minutesSince } from './lib/app-image.js';
import { scanFailureSaid } from './lib/code-scan.js';
import { scanCode } from './lib/code-scan-runs.js';
import { changedNow, git } from './lib/gate-runs.js';

const REPO = resolve(import.meta.dirname, '..');

async function main(): Promise<void> {
  const commit = git(REPO, ['rev-parse', 'HEAD']);
  const started = Date.now();
  console.log(`━━ findings in Koala's own code (Semgrep) at ${commit.slice(0, 12)}; it reads the commit alone, with no network, and blocks nothing`);
  const changed = changedNow(REPO);
  if (changed.length > 0) console.log(`not committed, so not read: ${changed.join(', ')}`);
  for (const line of await scanCode(REPO, commit)) console.log(line);
  console.log(`read in ${minutesSince(started)} min`);
}

main().catch((err: Error) => {
  console.error(`\n✗ scan:code: ${scanFailureSaid(err)}`);
  process.exit(1);
});
