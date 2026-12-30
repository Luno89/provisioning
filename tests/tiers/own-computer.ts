import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterAll } from 'vitest';
import { beforeEachCall } from './keep-real-properties.js';
import { asksForPassword, ownProgram } from './password-asks.js';
import { commandOf } from './started-command.js';

interface StartOptions { env?: NodeJS.ProcessEnv; cwd?: string | URL }

const optionsOf = (rest: readonly unknown[]): StartOptions => rest.find((one): one is StartOptions => typeof one === 'object' && one !== null && !Array.isArray(one)) ?? {};

const refused = new Set<string>();

for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync'] as const) {
  const real = childProcess[name] as (...args: unknown[]) => unknown;
  (childProcess as unknown as Record<string, unknown>)[name] = beforeEachCall(real, (given, ...rest) => {
    const { command, program, args } = commandOf(given, rest);
    if (!asksForPassword(program, args)) return;
    const { env = process.env, cwd } = optionsOf(rest);
    const own = ownProgram(command, env, cwd instanceof URL ? fileURLToPath(cwd) : cwd);
    if (own === undefined) return;
    const shown = [program, ...args].join(' ');
    refused.add(shown);
    throw new Error(`a test runs \`${shown}\` on this computer itself (${own}), which can ask the person at it for their password; it needs a stand-in of its own first on PATH, or a container`);
  });
}
syncBuiltinESMExports();

afterAll(() => {
  if (refused.size > 0) throw new Error(`this file ran on this computer itself what can ask the person at it for their password: ${[...refused].map((one) => `\`${one}\``).join(', ')}`);
});
