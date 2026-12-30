import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ReachedProgram {
  command: string | undefined;
  reads: string[];
  links: { at: string; to: string }[];
}

export interface ProgramPlace {
  home: string;
  searched: string | undefined;
  hidden: readonly string[];
}

export const SYSTEM_FOLDERS = ['/usr', '/opt', '/nix', '/home/linuxbrew/.linuxbrew'] as const;
export const ROOT_FOLDERS = ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32'] as const;

const ALWAYS_USEFUL = ['node', 'npm', 'npx'] as const;
const SHEBANG_BYTES = 512;

export const isWithin = (folder: string, candidate: string): boolean => candidate === folder || candidate.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`);

export const koalaFolders = (home: string): string[] => [path.join(home, '.local', 'share', 'koala'), path.join(home, '.config', 'koala')];

export const holdsMoreThanItself = (folder: string, home: string): boolean => [home, ...koalaFolders(home)].some((kept) => isWithin(folder, kept));

const isFile = (file: string): boolean => existsSync(file) && statSync(file).isFile();

const EXECUTABLE = 0o111;

const runnable = (file: string): boolean => isFile(file) && (statSync(file).mode & EXECUTABLE) !== 0;

function onSearched(name: string, searched: string | undefined): string | undefined {
  if (path.isAbsolute(name)) return runnable(name) ? name : undefined;
  return (searched ?? '').split(path.delimiter).filter(Boolean).map((folder) => path.join(folder, name)).find(runnable);
}

function interpreterOf(file: string): string | undefined {
  const start = Buffer.alloc(SHEBANG_BYTES);
  const opened = openSync(file, 'r');
  let read: number;
  try {
    read = readSync(opened, start, 0, SHEBANG_BYTES, 0);
  } finally {
    closeSync(opened);
  }
  const line = /^#!\s*([^\n]*)/.exec(start.toString('utf8', 0, read))?.[1];
  if (!line) return undefined;
  const [program, ...args] = line.trim().split(/\s+/);
  return program && path.basename(program) === 'env' ? args.find((arg) => !arg.startsWith('-') && !arg.includes('=')) : program;
}

const ancestorsOf = (file: string): string[] => {
  const folder = path.dirname(file);
  return folder === file ? [] : [folder, ...ancestorsOf(folder)];
};

const agentsFolder = (home: string): string => path.join(home, '.local', 'share', 'koala', 'agents');

function foldersOf(real: string, home: string): string[] {
  const agents = agentsFolder(home);
  if (isWithin(agents, real)) return [path.join(agents, path.relative(agents, real).split(path.sep)[0]!)];
  const ancestors = ancestorsOf(real);
  const environment = ancestors.find((folder) => existsSync(path.join(folder, 'pyvenv.cfg')));
  if (environment) {
    const python = /^home\s*=\s*(.+)$/m.exec(readFileSync(path.join(environment, 'pyvenv.cfg'), 'utf8'))?.[1]?.trim();
    return [environment, ...(python ? [path.dirname(realpathSync(python))] : [])];
  }
  const itsPackage = ancestors.find((folder) => existsSync(path.join(folder, 'package.json')));
  const packages = ancestors.map((folder) => (path.basename(folder) === 'node_modules' ? folder : path.join(folder, 'node_modules'))).filter((folder) => existsSync(folder));
  return itsPackage ? [itsPackage, ...packages] : [];
}

const namedBy = (arg: string): string | undefined => {
  const file = arg.startsWith('file://') ? fileURLToPath(arg) : arg;
  return path.isAbsolute(file) && isFile(file) ? file : undefined;
};

export function programReach(command: string, args: readonly string[], place: ProgramPlace): ReachedProgram {
  const { home, searched, hidden } = place;
  const holdsHidden = (folder: string): boolean => hidden.some((kept) => isWithin(folder, kept));
  const isHidden = (file: string): boolean => !isWithin(agentsFolder(home), file) && [file, realpathSync(file)].some((one) => hidden.some((kept) => isWithin(kept, one)));
  const reads = new Set<string>();
  const links = new Map<string, string>();
  const inSystem = (file: string): boolean => [...SYSTEM_FOLDERS, ...ROOT_FOLDERS].some((folder) => isWithin(folder, file));
  const seen = new Set<string>();

  const include = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const real = realpathSync(file);
    const interpreter = interpreterOf(real);
    const interpretedBy = interpreter ? onSearched(interpreter, searched) : undefined;
    if (interpretedBy) include(interpretedBy);
    if (real !== file && !inSystem(file)) links.set(file, real);
    if (inSystem(real)) return;
    const folders = foldersOf(real, home).filter((folder) => !inSystem(folder) && !holdsMoreThanItself(folder, home) && !holdsHidden(folder));
    for (const folder of folders) reads.add(folder);
    if (!folders.some((folder) => isWithin(folder, real))) reads.add(real);
  };

  for (const name of ALWAYS_USEFUL) {
    const found = onSearched(name, searched);
    if (found) include(found);
  }
  const found = onSearched(command, searched);
  if (found) include(found);
  for (const arg of args) {
    const file = namedBy(arg);
    if (file && !isHidden(file)) include(file);
  }
  const widest = [...reads].filter((read) => ![...reads].some((other) => other !== read && isWithin(other, read)));
  return {
    command: found,
    reads: widest,
    links: [...links].filter(([at]) => !widest.some((read) => isWithin(read, at))).map(([at, to]) => ({ at, to })),
  };
}
