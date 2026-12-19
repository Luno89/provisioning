#!/usr/bin/env -S npx tsx
import { resolve } from 'node:path';
import { localCommands, removeComposed } from '../packages/provision/src/index.js';

const COMPOSE = resolve(import.meta.dirname, '..', 'bin', 'docker-compose');

async function main(files: readonly string[]): Promise<void> {
  if (files.length === 0) throw new Error('name the compose files whose services to remove');
  const commands = localCommands(process.env);
  for (const file of files) {
    const removed = await removeComposed(commands, { program: [COMPOSE], files: [file] });
    console.log(removed.length > 0 ? `removed ${removed.join(', ')} of ${file}` : `nothing of ${file} was there`);
  }
}

main(process.argv.slice(2)).catch((err: Error) => {
  console.error(`the compose services could not be removed: ${err.message}`);
  process.exitCode = 1;
});
