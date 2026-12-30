import { describe, expect, it } from 'vitest';
import { exitCodeOf, startedAs, type Command } from './database-command.js';

async function ended(command: Command) {
  const printed: string[] = [];
  const complained: string[] = [];
  const program = { env: { TZ: 'UTC' } as Record<string, string>, argv: ['node', 'command.ts', 'list', 'all'] };
  const code = await exitCodeOf(command, program, { log: (line: string) => { printed.push(line); }, error: (line: string) => { complained.push(line); } }, { config: ({ path }) => { program.env.READ = path.split('/').slice(-3).join('/'); } });
  return { code, printed, complained };
}

describe('a command an operator runs', () => {
  it('runs only when its own file is the one started, not when another imports it', () => {
    expect(['/koala/src/command.ts', '/koala/src/other.ts', undefined].map((started) => startedAs('file:///koala/src/command.ts', ['node', ...(started ? [started] : [])]))).toEqual([true, false, false]);
  });

  it('is given what follows its own name and the backend\'s own settings file, and ends with its own code', async () => {
    expect(await ended(async (env, args, say) => {
      say(`${args.join(' ')} with ${env.READ} in ${env.TZ}`);
      return { code: 0 };
    })).toEqual({ code: 0, printed: ['list all with apps/backend/.env in UTC'], complained: [] });
  });

  it('says why it failed where errors go, apart from what it prints', async () => {
    expect(await ended(async () => ({ code: 2, why: 'usage: list' }))).toEqual({ code: 2, printed: [], complained: ['usage: list'] });
  });
});
