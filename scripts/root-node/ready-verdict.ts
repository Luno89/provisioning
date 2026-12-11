import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as Readiness from '../../apps/backend/src/platform/lib/readiness.js';

async function judged(repo: string | undefined, status: string | undefined): Promise<string> {
  if (!repo || !status) throw new Error('ready-verdict.ts is given the release checkout root runs from and the status root answered');
  const { readinessVerdict } = await import(pathToFileURL(join(repo, 'apps/backend/src/platform/lib/readiness.ts')).href) as typeof Readiness;
  const verdict = readinessVerdict(Number(status), readFileSync(0, 'utf8'));
  return verdict.state === 'ready' ? 'ready' : verdict.state === 'waiting' ? `waiting ${verdict.on}` : `hopeless ${verdict.reason}`;
}

judged(process.argv[2], process.argv[3]).then((said) => console.log(said), (err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
