import type { Codebase, Kind, Layer, Link, Run, Sharing } from '@koala/coupling';
import type { Ran, RanRange } from './collect.js';
import type { Edge, Graph, Unit } from './graph.js';
import { judge, siteRan, unitsRanBy } from './join.js';
import { STARTUP } from './live.js';
import { areaOf } from './workspaces.js';

const CROSS_PROCESS: ReadonlySet<Edge['through']> = new Set(['temporal', 'socket', 'http', 'env']);

export const crossesProcess = (edge: Edge): boolean => CROSS_PROCESS.has(edge.through);

export const SERVICES: Readonly<Record<string, Layer>> = {
  mongodb: 'component',
  'connect-mongo': 'component',
  '@temporalio/client': 'component',
  '@temporalio/worker': 'component',
  '@temporalio/activity': 'component',
  '@temporalio/proto': 'component',
  'node:child_process': 'component',
  'node:net': 'component',
  'node:tls': 'component',
  'node:http': 'component',
  'node:http2': 'component',
  fetch: 'component',
  undici: 'component',
  '@agentclientprotocol/sdk': 'component',
  minio: 'container',
  nodemailer: 'container',
  'web-push': 'container',
  'openid-client': 'container',
  'oidc-provider': 'container',
  cdktf: 'container',
};

export const SERVICE_FAMILIES: ReadonlyArray<readonly [prefix: string, layer: Layer]> = [
  ['@opentelemetry/exporter-', 'component'],
];

export const IN_PROCESS: Layer = 'unit';

export const realFromOf = (module: string): Layer =>
  SERVICES[module] ?? SERVICE_FAMILIES.find(([prefix]) => module.startsWith(prefix))?.[1] ?? IN_PROCESS;

export const isService = (module: string): boolean => realFromOf(module) !== IN_PROCESS;

export const SHARING: Sharing = { service: 0.6, resource: 0.2, operation: 0.2 };

export interface Since { files: string[]; versions: Record<string, string> }

export type LineSpan = readonly [number, number];

export interface Context {
  changed: readonly string[];
  changedLines?: Readonly<Record<string, readonly LineSpan[]>>;
  removedAfter?: Readonly<Record<string, readonly number[]>>;
  since?: (testFile: string) => Since | undefined;
  versions?: Record<string, string>;
  churn?: Record<string, number>;
  failures?: Record<string, number>;
}

const NAMED = /\.(component|contract|dependency|container)\.test\.[a-z]+$/;
const INTEGRATION = /\.integration\.test\.[a-z]+$/;

export const ASSEMBLES = /^apps\/backend\/src\/[a-z-]+\/wiring\/[^/]+\.ts$|^apps\/(backend|local-agent)\/src\/index\.ts$|^apps\/local-agent\/src\/agent-work\.ts$/;

export const JUDGED_FROM = '8e1d039ee8a9291bcc868f26f385db2752918496';

export const changedBase = (at: { shipped: string; startShipped: boolean }): string => (at.startShipped ? at.shipped : JUDGED_FROM);

export const layerOf = (testFile: string): Layer => {
  if (/-live\.ts$/.test(testFile) || testFile === STARTUP) return 'vm';
  const named = NAMED.exec(testFile)?.[1];
  if (named === 'dependency') return 'container';
  if (named === 'component' || named === 'contract' || named === 'container') return named;
  return INTEGRATION.test(testFile) ? 'component' : 'unit';
};

const REAL_THINGS = /(^|\/)testing\/(real-[^/]+|private-cluster|cluster-wide|root-services-world|containers?|temporal-test-env)\.ts$/;
const CONTRACTS = /(^|\/)testing\/[^/]*contract\.ts$/;

const ranAny = (run: Ran, matching: RegExp): boolean =>
  Object.entries(run.files).some(([file, ranges]) => matching.test(file) && ranges.some((range) => range.count > 0));

export function layerOfRun(run: Ran): Layer {
  if (!INTEGRATION.test(run.testFile)) return layerOf(run.testFile);
  if (ranAny(run, REAL_THINGS)) return 'container';
  return ranAny(run, CONTRACTS) ? 'contract' : 'component';
}

const judged = (unit: Unit): boolean => !unit.inTest && !unit.noBehaviour && unit.name !== '(module)';

function kindOf(edge: Edge, graph: Graph): Kind {
  if (edge.through === 'dependency') return 'dependency';
  if (crossesProcess(edge)) return 'composition';
  const from = graph.units[edge.from];
  const crosses = from !== undefined && edge.to.some((id) => graph.units[id] !== undefined && areaOf(graph.units[id]!.file) !== areaOf(from.file));
  return crosses ? 'composition' : 'logic';
}

function linkIds(edges: readonly Edge[]): string[] {
  const short = edges.map((edge) => `${edge.site.file}:${edge.site.line}`);
  const seen = new Map<string, number>();
  for (const id of short) seen.set(id, (seen.get(id) ?? 0) + 1);
  const given = new Map<string, number>();
  return edges.map((edge, index) => {
    const id = seen.get(short[index]!)! > 1 ? `${short[index]}:${edge.site.column}` : short[index]!;
    const count = (given.get(id) ?? 0) + 1;
    given.set(id, count);
    return count === 1 ? id : `${id}#${count}`;
  });
}

const handlerRan = (ranges: readonly RanRange[] | undefined, handler: { line: number; endLine: number }): boolean =>
  (ranges ?? []).some((range) => range.count > 0 && range.start.line >= handler.line && range.end.line <= handler.endLine);

function enclosingOf(units: readonly Unit[]): Map<string, string> {
  const byFile = new Map<string, Unit[]>();
  for (const unit of units) if (unit.name !== '(module)') byFile.set(unit.file, [...(byFile.get(unit.file) ?? []), unit]);
  const within = new Map<string, string>();
  for (const inFile of byFile.values()) {
    for (const unit of inFile) {
      const around = inFile.filter((other) => other !== unit && other.start <= unit.start && other.end >= unit.end && other.end - other.start > unit.end - unit.start);
      const nearest = around.reduce<Unit | undefined>((best, other) => (best === undefined || other.end - other.start < best.end - best.start ? other : best), undefined);
      if (nearest) within.set(unit.id, nearest.id);
    }
  }
  return within;
}

export function codebaseOf(graph: Graph, ran: readonly Ran[], context: Context): Codebase {
  const units = Object.values(graph.units).filter(judged);
  const kept = new Set(units.map((unit) => unit.id));
  const within = enclosingOf(Object.values(graph.units));
  const ids = linkIds(graph.edges);
  const links: Link[] = graph.edges.map((edge, index): Link => {
    if (edge.through !== 'dependency') return { id: ids[index]!, from: edge.from, to: edge.to.filter((id) => kept.has(id)), kind: kindOf(edge, graph) };
    return { id: ids[index]!, from: edge.from, to: edge.to, kind: 'dependency', ...(edge.path ? { path: edge.path, realFrom: realFromOf(edge.path[0] ?? '') } : {}) };
  });
  const outward = graph.edges.map((edge, index) => ({ edge, id: ids[index]! })).filter(({ edge }) => edge.through === 'dependency');
  const failing = outward.filter(({ edge }) => edge.handler !== undefined);
  for (const { edge, id } of failing) {
    const [service = '', ...rest] = edge.path ?? [];
    links.push({ id: `${id}!fails`, from: edge.from, to: edge.to, kind: 'dependency', path: [`${service}!fails`, ...rest], ...(edge.path ? { realFrom: realFromOf(service) } : {}) });
  }
  const provedBy = new Map<string, string[]>();
  judge(graph, ran, () => 'unit').forEach((entry, index) => {
    for (const covered of entry.covered) provedBy.set(covered.test, [...(provedBy.get(covered.test) ?? []), ids[index]!]);
  });
  const unitsBy = new Map<string, string[]>();
  for (const [unit, tests] of unitsRanBy(graph, ran)) {
    if (!kept.has(unit)) continue;
    for (const test of new Set(tests)) unitsBy.set(test, [...(unitsBy.get(test) ?? []), unit]);
  }
  const unitsIn = (files: readonly string[]): string[] => { const set = new Set(files); return units.filter((unit) => set.has(unit.file)).map((unit) => unit.id).sort(); };
  const changedUnits = (): string[] => {
    const found = new Set(unitsIn(context.changed));
    const kept = new Set(units.map((unit) => unit.id));
    const spanned = (file: string) => Object.values(graph.units).filter((unit) => unit.file === file && unit.ends !== undefined);
    const holdingAll = (inFile: readonly Unit[], from: number, to: number): void => {
      const holding = inFile.filter((unit) => unit.line <= from && unit.ends!.line >= to);
      const innermost = holding.reduce<Unit | undefined>((best, unit) => (best === undefined || unit.ends!.line - unit.line < best.ends!.line - best.line ? unit : best), undefined);
      if (innermost && kept.has(innermost.id)) found.add(innermost.id);
    };
    for (const [file, spans] of Object.entries(context.changedLines ?? {})) {
      const inFile = spanned(file);
      for (const [from, to] of spans) for (let line = from; line <= to; line += 1) holdingAll(inFile, line, line);
    }
    for (const [file, points] of Object.entries(context.removedAfter ?? {})) {
      const inFile = spanned(file);
      for (const line of points) holdingAll(inFile, line, line + 1);
    }
    return [...found].sort();
  };
  const runs: Run[] = ran.map((run): Run => {
    const since = context.since?.(run.testFile);
    return {
    test: run.testFile,
    layer: layerOfRun(run),
    units: [...new Set(unitsBy.get(run.testFile) ?? [])].sort(),
    links: [...new Set([
      ...(provedBy.get(run.testFile) ?? []),
      ...outward.filter(({ edge }) => siteRan(run.files[edge.site.file], { line: edge.site.line, column: edge.site.column })).map(({ id }) => id),
      ...failing.filter(({ edge }) => handlerRan(run.files[edge.site.file], edge.handler!)).map(({ id }) => `${id}!fails`),
    ])],
    ...(since ? { expired: unitsIn(since.files), versions: since.versions } : {}),
    };
  });
  const changes: Record<string, number> = {};
  for (const unit of units) if (context.churn?.[unit.file]) changes[unit.id] = context.churn[unit.file]!;
  const failures: Record<string, number> = {};
  for (const run of runs) {
    const failed = context.failures?.[run.test] ?? 0;
    if (failed > 0) for (const unit of run.units) failures[unit] = (failures[unit] ?? 0) + failed;
  }
  return {
    units: units.map((unit) => { const around = within.get(unit.id); return { id: unit.id, file: unit.file, name: unit.name, line: unit.line, ...(around ? { within: around } : {}), ...(ASSEMBLES.test(unit.file) ? { assembles: true } : {}) }; }),
    links,
    runs,
    changed: changedUnits(),
    ...(context.versions ? { versions: context.versions } : {}),
    ...(context.churn || context.failures ? { history: { changes, failures } } : {}),
  };
}

export function changedLinesIn(diff: string): { whole: string[]; lines: Record<string, LineSpan[]>; removedAfter: Record<string, number[]> } {
  const whole: string[] = [];
  const lines: Record<string, LineSpan[]> = {};
  const removedAfter: Record<string, number[]> = {};
  let file: string | undefined;
  let isNew = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) { file = undefined; isNew = false; continue; }
    if (line.startsWith('new file mode')) { isNew = true; continue; }
    if (line.startsWith('+++ ')) {
      file = line === '+++ /dev/null' ? undefined : line.replace(/^\+\+\+ b\//, '');
      if (file !== undefined && isNew) { whole.push(file); file = undefined; }
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || file === undefined) continue;
    const from = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count === 0) (removedAfter[file] ??= []).push(from);
    else (lines[file] ??= []).push([from, from + count - 1]);
  }
  return { whole, lines, removedAfter };
}

export function versionsIn(lock: string, modules: readonly string[]): Record<string, string> {
  const packages = (JSON.parse(lock) as { packages?: Record<string, { version?: string }> }).packages ?? {};
  const found: Record<string, string> = {};
  for (const module of modules) {
    const version = packages[`node_modules/${module}`]?.version;
    if (version !== undefined) found[module] = version;
  }
  return found;
}
