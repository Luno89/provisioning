import { basename } from 'node:path';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

export interface StartedCommand { command: string; program: string; args: string[] }

export function commandOf(command: unknown, rest: unknown[]): StartedCommand {
  const given = Array.isArray(rest[0]) ? rest[0].map(String) : undefined;
  const words = given === undefined ? String(command).trim().split(/\s+/) : [String(command), ...given];
  const [first = '', ...args] = words;
  const program = basename(first);
  const script = args[args.indexOf('-c') + 1];
  if (SHELLS.has(program) && args.includes('-c') && script !== undefined) return commandOf(script, []);
  return { command: first, program, args };
}
