import { access, constants, mkdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scratchFolder, writeWhole } from '@koala/engine-core/files';
import { spawnedProcesses, withEnvironment } from '@koala/engine-core/node-processes';
import type { Streams } from '@koala/engine-core/processes';
import { downloadChecked, watchOf, type CommandRunner, type Watch } from '@koala/provision';
import { onMachine } from '../machine-cluster.js';

export const accountGroup = async (commands: CommandRunner, name: string): Promise<string> =>
  (await commands.run({ command: 'id', args: ['-gn', name] }, { line: () => undefined })).stdout.trim();

export interface Scratch {
  dir: string;
  remove(): Promise<void>;
}

export interface JoinHost {
  platform: NodeJS.Platform;
  arch: string;
  uid: number;
  user: string;
  group: string;
  home: string;
  hostname: string;
  memoryKiB: number;
  os: string;
  env: Readonly<Record<string, string | undefined>>;
  at(file: string): string;
  read(file: string): Promise<string | undefined>;
  executable(file: string): Promise<boolean>;
  readOwn(file: string): Promise<string | undefined>;
  ownExecutable(file: string): Promise<boolean>;
  which(name: string): Promise<string | undefined>;
  modified(file: string): Promise<number | undefined>;
  writeOwn(file: string, content: string, mode: number): Promise<void>;
  makeFolder(folder: string): Promise<string>;
  scratch(): Promise<Scratch>;
  download(what: string, url: string, to: string, sha256: string): Promise<void>;
  follow(file: string, args: readonly string[], heard: (chunk: string) => void): Promise<Watch>;
  fetch: typeof fetch;
}

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR';

export interface LocalHostOptions {
  env: Readonly<Record<string, string | undefined>>;
  machineRoot: string;
  user: { uid: number; name: string; group: string; home: string };
  hostname: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetch?: typeof fetch;
  streams?: Streams;
}

const readText = (at: string, file: string): Promise<string | undefined> => readFile(at, 'utf8').then((text) => text, (err: unknown) => {
  if (missing(err)) return undefined;
  throw new Error(`${file} could not be read: ${(err as Error).message}`);
});

export function localJoinHost(options: LocalHostOptions): JoinHost {
  const at = onMachine(options.machineRoot);
  const streams = options.streams ?? spawnedProcesses(withEnvironment(options.env));
  const executable = (file: string): Promise<boolean> => access(file, constants.X_OK).then(() => true, (err: unknown) => {
    if (missing(err) || (err as NodeJS.ErrnoException).code === 'EACCES') return false;
    throw err;
  });
  return {
    platform: options.platform ?? process.platform,
    arch: options.arch ?? os.arch(),
    uid: options.user.uid,
    user: options.user.name,
    group: options.user.group,
    home: options.user.home,
    hostname: options.hostname,
    memoryKiB: Math.floor(os.totalmem() / 1024),
    os: `${os.type()} ${os.machine()}`,
    env: options.env,
    at,
    read: (file) => readText(at(file), file),
    executable: (file) => executable(at(file)),
    readOwn: (file) => readText(file, file),
    ownExecutable: executable,
    which: async (name) => {
      for (const dir of (options.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
        if (await executable(path.join(dir, name))) return path.join(dir, name);
      }
      return undefined;
    },
    modified: (file) => stat(file).then((found) => found.mtimeMs, (err: unknown) => {
      if (missing(err)) return undefined;
      throw err;
    }),
    writeOwn: async (file, content, mode) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeWhole(file, content, mode);
    },
    makeFolder: async (folder) => {
      await mkdir(folder, { recursive: true });
      return folder;
    },
    scratch: async () => {
      const dir = scratchFolder('koala-join');
      return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
    },
    download: (what, url, to, sha256) => downloadChecked({ what, url, to, sha256, fetcher: options.fetch ?? fetch }),
    follow: async (file, args, heard) => watchOf(streams.follow({ command: file, args }, heard)),
    fetch: options.fetch ?? fetch,
  };
}

export const stopsOnCtrlC = (stop: () => void): (() => void) => {
  process.once('SIGINT', stop);
  return () => { process.off('SIGINT', stop); };
};

const STOPPING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export const stopsOnSignals = (stop: (signal: string) => void): (() => void) => {
  const handlers = STOPPING_SIGNALS.map((signal) => [signal, () => stop(signal)] as const);
  for (const [signal, handler] of handlers) process.once(signal, handler);
  return () => { for (const [signal, handler] of handlers) process.off(signal, handler); };
};
