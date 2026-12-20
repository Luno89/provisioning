import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createDatabase, databaseSettingsFrom, type Database } from '../platform/index.js';
import { removeKoalaRecords } from '../instances/index.js';

const USAGE = 'usage: npm run instances -w apps/backend -- list | remove <id> (a Koala is added only by putting it on one of its owner\'s machines)';

export async function instancesCommand(db: Pick<Database, 'instances' | 'accounts'>, args: readonly string[], say: (line: string) => void): Promise<number> {
  const [command, ...rest] = args;
  if (command === 'list') {
    const all = await db.instances.getInstances();
    if (all.length === 0) say('no instances registered');
    for (const instance of all) say(`${instance.id}\t${instance.ownerId}\t${instance.url}`);
    return 0;
  }
  if (command === 'remove' && rest.length === 1) {
    const removed = await removeKoalaRecords(db, rest[0]!);
    say(`removed ${rest[0]}: ${JSON.stringify(removed)}`);
    return 0;
  }
  say(USAGE);
  return 2;
}

async function main(): Promise<void> {
  dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env'), quiet: true });
  const db = createDatabase(databaseSettingsFrom(process.env));
  await db.init();
  process.exit(await instancesCommand(db, process.argv.slice(2), (line) => console.log(line)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
}
