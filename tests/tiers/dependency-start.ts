import { relative } from 'node:path';

export type StartedFrom = { product: string } | { test: string };

export type TestOwnStarts = Readonly<Record<string, readonly string[]>>;

const DEPENDENCIES: Readonly<Record<string, (args: readonly string[]) => string | undefined>> = {
  mongod: () => 'mongod',
  minio: () => 'minio',
  gitea: () => 'gitea',
  headscale: () => 'headscale',
  registry: () => 'registry',
  temporal: (args) => (args[0] === 'server' ? 'temporal server' : undefined),
  caddy: (args) => (args[0] === 'run' || args[0] === 'start' ? 'caddy' : undefined),
  k3s: (args) => (args[0] === 'server' || args[0] === 'agent' ? `k3s ${args[0]}` : undefined),
  docker: (args) => {
    if (args[0] === 'run' || args[0] === 'create') return 'docker run';
    if (args[0] === 'compose' && args.includes('up')) return 'docker compose up';
    return undefined;
  },
  'docker-compose': (args) => (args.includes('up') ? 'docker compose up' : undefined),
};

export function dependencyStarted(program: string, args: readonly string[]): string | undefined {
  return DEPENDENCIES[program.startsWith('mongod-') ? 'mongod' : program]?.(args);
}

const FRAME_PATH = /\(?((?:\/|[A-Za-z]:\\)[^():]+):\d+:\d+\)?\s*$/;
const GUARD_FILES = new Set(['tests/tiers/own-dependencies.ts', 'tests/tiers/dependency-start.ts', 'tests/tiers/guard.ts', 'tests/tiers/keep-real-properties.ts']);
const GENERIC_RUNNERS = new Set([
  'packages/provision/src/commands.ts',
  'packages/provision/src/local-commands.ts',
  'packages/provision/src/process.ts',
  'packages/provision/src/service.ts',
  'packages/provision/src/compose.ts',
]);
const isGenericRunner = (path: string): boolean => GENERIC_RUNNERS.has(path) || /^packages\/engine-core\/src\/(node-)?processes[^/]*\.ts$/.test(path);

const isTestSide = (path: string): boolean =>
  path.startsWith('tests/') || /(^|\/)testing\//.test(path) || /\.(test|integration\.test|component\.test|contract\.test|container\.test|fixture)\.tsx?$/.test(path);

const isProduct = (path: string): boolean =>
  !isTestSide(path) && (/^(apps|packages)\/[^/]+\/src\//.test(path) || path.startsWith('scripts/'));

export function startedFrom(stack: string, repo: string): StartedFrom | undefined {
  const paths = stack.split('\n').slice(1)
    .map((line) => FRAME_PATH.exec(line)?.[1])
    .filter((path): path is string => path !== undefined)
    .map((path) => relative(repo, path))
    .filter((path) => !path.startsWith('..') && !path.includes('node_modules/') && !GUARD_FILES.has(path) && !isGenericRunner(path));
  const decided = paths.find((path) => isProduct(path) || isTestSide(path));
  if (decided === undefined) return undefined;
  return isProduct(decided) ? { product: decided } : { test: decided };
}

const WHERE = 'a test starts a dependency only through the product\'s step for it (packages/provision)';

export function startVerdict(started: string, from: StartedFrom | undefined, allowed: TestOwnStarts): string | undefined {
  if (!from) return `something with no frame in this repo starts ${started}; ${WHERE}`;
  if ('product' in from) return undefined;
  const listed = allowed[from.test] ?? [];
  if (listed.includes('*') || listed.includes(started)) return undefined;
  return `${from.test} starts ${started} itself; ${WHERE}, and gives the product the step when it has none`;
}
