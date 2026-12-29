import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createDatabase, databaseSettingsFrom } from '../platform/index.js';
import { prepareProviderLink, SecurityEvents } from '../accounts/index.js';

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env'), quiet: true });

const USAGE = 'usage: npm run accounts -w apps/backend -- prepare-provider-link <user-id> <email>';

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'prepare-provider-link' || rest.length !== 2) {
    console.error(USAGE);
    process.exit(2);
  }
  const [userId, given] = rest as [string, string];
  const db = createDatabase(databaseSettingsFrom(process.env));
  await db.init();
  try {
    const email = await prepareProviderLink({ store: db.accounts, security: new SecurityEvents({ store: db.accounts }) }, userId, given);
    console.log(`${userId} is now ${email}, confirmed, with no provider linked: the next Google, GitHub or OpenID sign-in that says ${email} is verified joins it. Root emails the person what changed.`);
  } finally {
    await db.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
