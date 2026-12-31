import { fileURLToPath } from 'node:url';
import type { TestProjectInlineConfiguration } from 'vitest/config';
import type { PluginOption } from 'vite';
import type { Tier } from '../lib/timings.js';
import { ownRunUnlessGiven } from './own-run.js';
import { collectUnlessGiven } from '../coupling/staged.js';

const here = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

export const INTEGRATION = '**/*.integration.test.{ts,tsx,mjs}';
export const COMPONENT = '**/*.component.test.{ts,tsx,mjs}';
export const CONTRACT = '**/*.contract.test.{ts,tsx,mjs}';
export const DEPENDENCY = '**/*.dependency.test.{ts,tsx,mjs}';
export const CONTAINER = '**/*.container.test.{ts,tsx,mjs}';
export const ONE_REAL = '**/*.real-*.test.{ts,tsx,mjs}';
export const REPORTERS = ['default', here('./soonest-first.ts'), here('./stuck-reporter.ts'), here('./failure-reporter.ts'), here('./at-once-reporter.ts'), here('./passed-reporter.ts'), here('./timing-reporter.ts'), here('./status-reporter.ts'), here('../coupling/proof-reporter.ts')];
export const RUNNER = here('./cut-runner.ts');
const UNIT_GUARD = here('./unit-guard.ts');
const OWN_DEPENDENCIES = here('./own-dependencies.ts');
const OWN_DEPENDENCIES_SETUP = here('./own-dependencies-setup.ts');
const OWN_COMPUTER = here('./own-computer.ts');
const COMPONENT_GUARD = here('./component-guard.ts');
const CONTRACT_GUARD = here('./contract-guard.ts');
const CONTAINER_GUARD = here('./container-guard.ts');
export const STATUS_SETUP = here('./status-setup.ts');
const OWN_HOME = here('./home.ts');
export const OWN_PROCESSES = here('./own-processes.ts');
export const SETUP_LIMIT_START = here('./setup-limit-start.ts');
export const SETUP_LIMIT_END = here('./setup-limit-end.ts');
const CLUSTER_TURN = here('./cluster-turn-setup.ts');
const COUPLING = here('../coupling/vitest-setup.ts');
const WORLD = here('../../packages/environments/testing/world-setup.ts');
const UNIT_WORLD = here('../../packages/environments/testing/unit-world-setup.ts');

export function projectOfTest(file: string): string {
  const named = /\.(component|contract|dependency|container|integration|real-[^/.]+)\.test\.(ts|tsx|mjs)$/.exec(file)?.[1];
  if (named === undefined) return 'unit';
  return named.startsWith('real-') ? 'integration' : named;
}

export interface Setup { globalSetup: string; setupFiles?: string[]; clusters?: boolean }

export const SETUPS_WANTED = 'KOALA_SETUPS';

export function wantedSetups(optional: Readonly<Record<string, Setup>>, wanted: string | undefined, workspace: readonly string[] = Object.keys(optional)): Setup[] {
  if (wanted === undefined) return Object.values(optional);
  const names = wanted.split(',').filter(Boolean);
  const unknown = names.filter((name) => !workspace.includes(name));
  if (unknown.length > 0) throw new Error(`${SETUPS_WANTED} names ${unknown.join(', ')}, which this workspace does not set up; it sets up ${workspace.join(', ') || 'nothing optional'}`);
  return names.filter((name) => name in optional).map((name) => optional[name]!);
}

export interface LayerOptions { clusters?: boolean; setupFiles?: string[]; globalSetup?: string[]; optional?: Record<string, Setup>; env?: Record<string, string>; environment?: string; plugins?: PluginOption[] }

export interface Tiers {
  include: string[];
  exclude?: string[];
  setupFiles?: string[];
  unit?: { setupFiles?: string[] };
  component?: LayerOptions;
  contract?: LayerOptions;
  dependency?: LayerOptions;
  container?: LayerOptions;
  integration?: LayerOptions;
}

export const timeLimits = (_tier: Tier): { testTimeout: number; hookTimeout: number } => ({ testTimeout: 0, hookTimeout: 0 });

const named = (include: string[], kind: string): string[] => include.map((pattern) => pattern.replace(/\*\.test\.([^/]+)$/, `*.${kind}.test.$1`));

export function tiers(options: Tiers): TestProjectInlineConfiguration[] {
  ownRunUnlessGiven(process.env);
  collectUnlessGiven(process.env);
  const exclude = ['**/node_modules/**', ...(options.exclude ?? [])];
  const setup = options.setupFiles ?? [];
  const workspaceSetups = [...new Set([options.component, options.contract, options.dependency, options.container, options.integration].flatMap((one) => Object.keys(one?.optional ?? {})))];
  const layer = (name: Tier, include: string[], layerOptions: LayerOptions | undefined, guard: string | undefined): TestProjectInlineConfiguration => {
    const optional = layerOptions?.optional ? wantedSetups(layerOptions.optional, process.env[SETUPS_WANTED], workspaceSetups) : [];
    const clusters = layerOptions?.clusters === true || optional.some((one) => one.clusters);
    return {
      extends: true,
      ...(layerOptions?.plugins ? { plugins: layerOptions.plugins } : {}),
      test: {
        name,
        runner: RUNNER,
        ...timeLimits(name),
        include,
        exclude,
        expect: { requireAssertions: true },
        globalSetup: [...(clusters ? [CLUSTER_TURN] : []), SETUP_LIMIT_START, OWN_DEPENDENCIES_SETUP, WORLD, ...(layerOptions?.globalSetup ?? []), ...optional.map((one) => one.globalSetup), SETUP_LIMIT_END],
        ...(layerOptions?.env ? { env: layerOptions.env } : {}),
        ...(layerOptions?.environment ? { environment: layerOptions.environment } : {}),
        setupFiles: [OWN_PROCESSES, OWN_HOME, STATUS_SETUP, OWN_DEPENDENCIES, OWN_COMPUTER, ...(guard ? [guard] : []), ...setup, ...(layerOptions?.setupFiles ?? []), ...optional.flatMap((one) => one.setupFiles ?? []), COUPLING],
      },
    };
  };
  const integration = [...named(options.include, 'integration'), ...named(options.include, 'real-*')];
  return [
    {
      extends: true,
      test: { name: 'unit', runner: RUNNER, ...timeLimits('unit'), globalSetup: [SETUP_LIMIT_START, OWN_DEPENDENCIES_SETUP, UNIT_WORLD, SETUP_LIMIT_END], include: options.include, exclude: [...exclude, INTEGRATION, ONE_REAL, COMPONENT, CONTRACT, DEPENDENCY, CONTAINER, ...integration, ...named(options.include, 'component'), ...named(options.include, 'contract'), ...named(options.include, 'dependency'), ...named(options.include, 'container')], setupFiles: [OWN_HOME, STATUS_SETUP, OWN_DEPENDENCIES, OWN_COMPUTER, UNIT_GUARD, ...setup, ...(options.unit?.setupFiles ?? []), COUPLING], expect: { requireAssertions: true } },
    },
    layer('component', named(options.include, 'component'), options.component, COMPONENT_GUARD),
    layer('contract', named(options.include, 'contract'), options.contract ?? options.component, CONTRACT_GUARD),
    layer('dependency', named(options.include, 'dependency'), options.dependency, undefined),
    layer('container', named(options.include, 'container'), options.container, CONTAINER_GUARD),
    layer('integration', integration, options.integration, undefined),
  ];
}
