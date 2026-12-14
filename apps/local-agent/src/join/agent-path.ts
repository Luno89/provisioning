import path from 'node:path';
import { CommandFailed, type CommandRunner } from '@koala/provision';
import { SILENT } from './context.js';
import type { JoinHost } from './host.js';

const nvmDir = (host: JoinHost): string =>
  host.env.NVM_DIR || (host.env.XDG_CONFIG_HOME ? path.join(host.env.XDG_CONFIG_HOME, 'nvm') : path.join(host.home, '.nvm'));

async function npmGlobalBin(host: JoinHost, commands: CommandRunner): Promise<string | undefined> {
  const npm = await host.which('npm');
  if (!npm) return undefined;
  const prefix = (await commands.run({ command: npm, args: ['prefix', '-g'] }, SILENT)).stdout.trim();
  if (!path.isAbsolute(prefix)) throw new Error(`${npm} prefix -g named no folder (it said ${prefix || 'nothing'}), so Koala cannot tell where npm installs coding agents here`);
  return path.join(prefix, 'bin');
}

type NvmDefault = { bin: string } | { absent: true } | { unnamed: string };

async function nvmDefaultBin(host: JoinHost, commands: CommandRunner): Promise<NvmDefault> {
  const dir = nvmDir(host);
  if (await host.modified(path.join(dir, 'nvm.sh')) === undefined) return { absent: true };
  try {
    const node = (await commands.run({ command: 'sh', args: ['-c', '. "$1/nvm.sh" --no-use && nvm which default', 'nvm', dir] }, SILENT)).stdout.trim();
    if (!path.isAbsolute(node)) throw new Error(`nvm which default named no Node.js (it said ${node || 'nothing'}), so Koala cannot tell where npm installs coding agents under nvm`);
    return { bin: path.dirname(node) };
  } catch (err) {
    if (!(err instanceof CommandFailed)) throw err;
    return { unnamed: err.tail.at(-1) ?? err.message };
  }
}

export async function agentSearchPath(host: JoinHost, commands: CommandRunner, say: (line: string) => void): Promise<string> {
  const npm = await npmGlobalBin(host, commands);
  const nvmDefault = await nvmDefaultBin(host, commands);
  if ('unnamed' in nvmDefault) say(`nvm names no default Node.js installed here (${nvmDefault.unnamed}), so the machine agent does not look for coding agents installed with npm under nvm; name one with nvm alias default <version> and run this command again`);
  const nvm = 'bin' in nvmDefault ? nvmDefault.bin : undefined;
  const folders = [
    ...(host.env.PATH ?? '').split(path.delimiter),
    path.join(host.home, '.local', 'bin'),
    path.join(host.home, 'bin'),
    ...(npm ? [npm] : []),
    ...(nvm ? [nvm] : []),
  ];
  return [...new Set(folders.filter(Boolean))].join(path.delimiter);
}
