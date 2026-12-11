import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ovhContractAccountFrom } from '../apps/backend/src/infrastructure/testing/ovh-contract-account.js';

const CONTRACT = fileURLToPath(new URL('../apps/backend/src/infrastructure/testing/ovh-real-contract.ts', import.meta.url));

async function main(): Promise<void> {
  ovhContractAccountFrom(process.env);
  const { startVitest } = await import('vitest/node');
  const vitest = await startVitest('test', [], { config: false, root: dirname(CONTRACT), include: [basename(CONTRACT)], watch: false, passWithNoTests: false });
  const files = vitest.state.getFiles();
  const notPassed = files.filter((file) => file.result?.state !== 'pass').map((file) => `${file.name}: ${file.result?.state ?? 'not run'}`);
  if (files.length === 0) throw new Error(`the OVHcloud contract ran no file from ${CONTRACT}`);
  if (notPassed.length > 0 || process.exitCode) throw new Error(`OVHcloud's real Public Cloud does not hold to the contract its fake is held to: ${notPassed.join('; ') || 'see above'}`);
  console.log(`\n✓ OVHcloud's real Public Cloud holds to the contract its fake is held to`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
