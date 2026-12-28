import { parseArgs, type ParseArgsConfig } from 'node:util';
import { chooseKoala, koalaLines, koalasOf } from './koalas.js';
import { login } from './login.js';
import { logout } from './logout.js';
import { signedIn, type CliIo } from './signed-in.js';
import { apps, models, status } from './status.js';
import { SignInStopped } from './stopping.js';
import { machines, whoami } from './whoami.js';

export interface Answer {
  lines: string[];
  record?: unknown;
}

type Options = NonNullable<ParseArgsConfig['options']>;

interface Command {
  name: string;
  takes: string;
  about: string;
  options: Options;
  words: number;
  run(io: CliIo, given: { text(name: string): string | undefined; is(name: string): boolean; words: string[] }): Promise<Answer>;
}

const JSON_ANSWER: Options = { json: { type: 'boolean' } };
const ON_A_KOALA: Options = { ...JSON_ANSWER, koala: { type: 'string' } };

const listed = async (io: CliIo): Promise<Answer> => {
  const config = await signedIn(io);
  const koalas = await koalasOf(io, config);
  return { record: koalas, lines: koalaLines(koalas, config.koalaId) };
};

const COMMANDS: readonly Command[] = [
  {
    name: 'login', takes: '[--root <address>] [--device]', about: 'sign in to root in your browser, or with a code on any device', words: 0,
    options: { root: { type: 'string' }, device: { type: 'boolean' } },
    run: async (io, given) => ({ lines: await login(io, { root: given.text('root'), device: given.is('device') }) }),
  },
  { name: 'logout', takes: '', about: 'end this sign-in at root and forget it here', words: 0, options: {}, run: async (io) => ({ lines: await logout(io) }) },
  { name: 'whoami', takes: '[--json]', about: 'who is signed in, and the Koalas they reach', words: 0, options: JSON_ANSWER, run: (io) => whoami(io) },
  {
    name: 'use', takes: '[address] [--json]', about: 'list the Koalas you reach, or choose the one the commands act on', words: 1, options: JSON_ANSWER,
    run: async (io, { words: [address] }) => {
      if (address === undefined) return listed(io);
      const koala = await chooseKoala(io, address);
      return { record: koala, lines: [`koala now acts on ${koala.address}`] };
    },
  },
  { name: 'machines', takes: '[--json]', about: 'your machines, and whether each is online', words: 0, options: JSON_ANSWER, run: (io) => machines(io) },
  { name: 'status', takes: '[--koala <address>] [--json]', about: 'who you are on a Koala, its apps and its models', words: 0, options: ON_A_KOALA, run: (io, given) => status(io, given.text('koala')) },
  { name: 'apps list', takes: '[--koala <address>] [--json]', about: 'a Koala\'s apps and how each is', words: 0, options: ON_A_KOALA, run: (io, given) => apps(io, given.text('koala')) },
  { name: 'models list', takes: '[--koala <address>] [--json]', about: 'a Koala\'s models, the default marked', words: 0, options: ON_A_KOALA, run: (io, given) => models(io, given.text('koala')) },
];

const usageOf = (command: Command): string => `koala ${command.name}${command.takes ? ` ${command.takes}` : ''}`;
const USAGE = ['usage:', ...COMMANDS.map((command) => `  ${usageOf(command)}\n      ${command.about}`)];

const REFUSED = 2;
const FAILED = 1;
export const STOPPED = 130;

function parsed(command: Command, args: string[]): { values: Record<string, unknown>; words: string[] } | { refused: string } {
  try {
    const { values, positionals } = parseArgs({ args, options: command.options, allowPositionals: true, strict: true });
    const extra = positionals[command.words];
    return extra === undefined ? { values, words: positionals } : { refused: `koala ${command.name} does not take "${extra}"` };
  } catch (err) {
    return { refused: (err as Error).message };
  }
}

export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  if (argv.length === 0 || argv[0] === 'help' || argv.includes('--help')) {
    USAGE.forEach((line) => io.say(line));
    return 0;
  }
  const command = COMMANDS.find(({ name }) => name.split(' ').every((word, at) => argv[at] === word));
  if (!command) {
    [`there is no koala ${argv.join(' ')}`, ...USAGE].forEach((line) => io.warn(line));
    return REFUSED;
  }
  const given = parsed(command, argv.slice(command.name.split(' ').length));
  if ('refused' in given) {
    [given.refused, `usage: ${usageOf(command)}`].forEach((line) => io.warn(line));
    return REFUSED;
  }
  const text = (name: string): string | undefined => (typeof given.values[name] === 'string' ? given.values[name] : undefined);
  const is = (name: string): boolean => given.values[name] === true;
  try {
    const answer = await command.run(io, { text, is, words: given.words });
    if (is('json')) io.say(JSON.stringify(answer.record, null, 2));
    else answer.lines.forEach((line) => io.say(line));
    return 0;
  } catch (err) {
    io.warn((err as Error).message);
    return err instanceof SignInStopped ? STOPPED : FAILED;
  }
}
