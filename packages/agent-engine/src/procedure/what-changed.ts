import { canonicalJson } from '@koala/engine-core/canonical';
import type { GroupDefinition, PlacedNode, Procedure } from './schema.js';

export type DefinitionSort = 'procedure' | 'agent';

type Contents = Readonly<Record<string, unknown>>;

const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;
const listOf = <T>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);
const keysOf = (...held: unknown[]): string[] => [...new Set(held.flatMap((value) => Object.keys((value ?? {}) as object)))].sort();
const differing = (before: Contents, after: Contents, keys: readonly string[]): string[] => keys.filter((key) => !same(before[key], after[key]));

const LIMITS: Readonly<Record<string, string>> = {
  maxRounds: 'The most rounds',
  maxTokens: 'The most tokens',
  maxWallClockMs: 'The longest it runs, in milliseconds,',
  maxToolCalls: 'The most tool calls',
  maxDepth: 'The deepest it hands work on',
  maxChildRuns: 'The most runs it starts',
};

function limitsChanged(before: unknown, after: unknown): string[] {
  const was = (before ?? {}) as Contents;
  const is = (after ?? {}) as Contents;
  const known = Object.keys(LIMITS);
  return differing(was, is, [...known, ...keysOf(was, is).filter((key) => !known.includes(key))]).map((key) => {
    const limit = LIMITS[key] ?? `The limit ${key}`;
    if (is[key] === undefined) return `${limit} no longer has a limit`;
    return was[key] === undefined ? `${limit} is now ${String(is[key])}` : `${limit} went from ${String(was[key])} to ${String(is[key])}`;
  });
}

const renamed = (before: Contents, after: Contents): string[] => (same(before.name, after.name) ? [] : [`The name went from "${String(before.name)}" to "${String(after.name)}"`]);

const stepName = (step: PlacedNode): string => step.label ?? step.id;

function stepChanged(before: PlacedNode, after: PlacedNode): string[] {
  const said: string[] = [];
  const runs = (step: PlacedNode): string => step.group ?? step.kind;
  if (runs(before) !== runs(after)) said.push(`"${stepName(after)}" now runs ${runs(after)}, and ran ${runs(before)}`);
  if (stepName(before) !== stepName(after)) said.push(`Renamed the step "${stepName(before)}" to "${stepName(after)}"`);
  const settings = differing(before.settings, after.settings, keysOf(before.settings, after.settings));
  if (settings.length > 0) said.push(`Changed "${stepName(after)}": ${settings.join(', ')}`);
  if ((before.notes ?? '') !== (after.notes ?? '')) said.push(`Changed the notes on "${stepName(after)}"`);
  return said;
}

function bodyChanged(before: Contents, after: Contents): string[] {
  const was = new Map(listOf<PlacedNode>(before.nodes).map((step) => [step.id, step]));
  const is = new Map(listOf<PlacedNode>(after.nodes).map((step) => [step.id, step]));
  const nameOf = (id: string): string => { const step = is.get(id) ?? was.get(id); return step ? stepName(step) : id; };
  const said: string[] = [];
  if (!same(before.start, after.start)) said.push(`It starts at "${nameOf(String(after.start))}" instead of "${nameOf(String(before.start))}"`);
  for (const step of is.values()) if (!was.has(step.id)) said.push(`Added the step "${stepName(step)}"`);
  for (const step of was.values()) if (!is.has(step.id)) said.push(`Removed the step "${stepName(step)}"`);
  let moved = 0;
  for (const step of is.values()) {
    const earlier = was.get(step.id);
    if (!earlier) continue;
    said.push(...stepChanged(earlier, step));
    if (!same(earlier.position, step.position)) moved += 1;
  }
  if (moved > 0) said.push(`Moved ${counted(moved, 'step')} about`);

  const wires = (contents: Contents): Set<string> => new Set(listOf<unknown>(contents.wires).map((wire) => canonicalJson(wire)));
  const [had, has] = [wires(before), wires(after)];
  const added = [...has].filter((wire) => !had.has(wire)).length;
  const removed = [...had].filter((wire) => !has.has(wire)).length;
  if (added > 0) said.push(`Added ${counted(added, 'wire')}`);
  if (removed > 0) said.push(`Removed ${counted(removed, 'wire')}`);

  const waysOut = (contents: Contents, id: string): string[] => listOf<{ from: string }>(contents.flow).filter((way) => way.from === id).map((way) => canonicalJson(way)).sort();
  for (const id of is.keys()) if (was.has(id) && !same(waysOut(before, id), waysOut(after, id))) said.push(`"${nameOf(id)}" leads somewhere else`);
  return said;
}

function groupsChanged(before: Contents, after: Contents): string[] {
  const was = new Map(listOf<GroupDefinition>(before.groups).map((group) => [group.id, group]));
  const is = new Map(listOf<GroupDefinition>(after.groups).map((group) => [group.id, group]));
  return [
    ...[...is.values()].filter((group) => !was.has(group.id)).map((group) => `Added the group "${group.title}"`),
    ...[...was.values()].filter((group) => !is.has(group.id)).map((group) => `Removed the group "${group.title}"`),
    ...[...is.values()].filter((group) => was.has(group.id) && !same(was.get(group.id), group)).map((group) => `Changed the group "${group.title}"`),
  ];
}

const SAID_OF_A_PROCEDURE: ReadonlySet<string> = new Set(['name', 'describe', 'budget', 'start', 'nodes', 'wires', 'flow', 'groups'] satisfies (keyof Procedure)[]);

function procedureChanged(before: Contents, after: Contents): string[] {
  const others = differing(before, after, keysOf(before, after).filter((key) => !SAID_OF_A_PROCEDURE.has(key)));
  return [
    ...renamed(before, after),
    ...(same(before.describe, after.describe) ? [] : ['Rewrote what it is for']),
    ...limitsChanged(before.budget, after.budget),
    ...bodyChanged(before, after),
    ...groupsChanged(before, after),
    ...(others.length > 0 ? [`Changed ${others.join(', ')}`] : []),
  ];
}

const HELD: readonly { key: string; given: string; lost: string }[] = [
  { key: 'tools', given: 'Given the tool', lost: 'Lost the tool' },
  { key: 'servers', given: 'Given the MCP server', lost: 'Lost the MCP server' },
  { key: 'agents', given: 'Now hands work to', lost: 'No longer hands work to' },
];

const AGENT_PARTS: Readonly<Record<string, string>> = {
  description: 'what it is for',
  guidance: 'when to use it',
  returns: 'what it returns',
  failures: 'how it fails',
  maxEffect: 'how far its tools may go',
  sampling: 'the sampling',
  model: 'the model settings',
  environment: 'what its workspace needs',
  environmentSpec: 'its workspace',
  interface: 'what it takes and gives back',
  egressMode: 'what it may reach on the internet',
  concludeAfterMinutes: 'when a conversation concludes',
};

function linesBetween(before: string, after: string): { added: number; removed: number } {
  const left = new Map<string, number>();
  for (const line of before.split('\n')) left.set(line, (left.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of after.split('\n')) {
    const held = left.get(line) ?? 0;
    if (held > 0) left.set(line, held - 1);
    else added += 1;
  }
  return { added, removed: [...left.values()].reduce((total, held) => total + held, 0) };
}

function promptChanged(before: Contents, after: Contents): string[] {
  if (same(before.prompt, after.prompt)) return [];
  const { added, removed } = linesBetween(String(before.prompt ?? ''), String(after.prompt ?? ''));
  const said = [...(added > 0 ? [`${counted(added, 'line')} added`] : []), ...(removed > 0 ? [`${counted(removed, 'line')} removed`] : [])];
  return [`The prompt: ${said.length > 0 ? said.join(', ') : 'its lines are in another order'}`];
}

function agentChanged(before: Contents, after: Contents): string[] {
  const held = HELD.flatMap(({ key, given, lost }) => {
    const [had, has] = [listOf<string>(before[key]), listOf<string>(after[key])];
    return [...has.filter((name) => !had.includes(name)).map((name) => `${given} ${name}`), ...had.filter((name) => !has.includes(name)).map((name) => `${lost} ${name}`)];
  });
  const said = new Set(['name', 'prompt', 'procedure', 'budget', ...HELD.map(({ key }) => key)]);
  const others = differing(before, after, keysOf(before, after).filter((key) => !said.has(key)));
  const inOrder = [...Object.keys(AGENT_PARTS).filter((key) => others.includes(key)).map((key) => AGENT_PARTS[key]), ...others.filter((key) => !(key in AGENT_PARTS))];
  return [
    ...renamed(before, after),
    ...promptChanged(before, after),
    ...(same(before.procedure, after.procedure) ? [] : [`Runs the procedure ${String(after.procedure)}, and ran ${String(before.procedure)}`]),
    ...held,
    ...limitsChanged(before.budget, after.budget),
    ...(inOrder.length > 0 ? [`Changed ${inOrder.join(', ')}`] : []),
  ];
}

export function whatChanged(sort: DefinitionSort, before: Contents | undefined, after: Contents): string[] {
  if (!before) return ['It is new'];
  return sort === 'agent' ? agentChanged(before, after) : procedureChanged(before, after);
}

const written = (value: unknown): string => (typeof value === 'string' ? value : canonicalJson(value, { indent: 2 }));

export function definitionText(sort: DefinitionSort, contents: Contents): string {
  if (sort === 'procedure') return canonicalJson(contents, { indent: 2 });
  return keysOf(contents).map((key) => {
    const value = contents[key];
    const lines = Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value as string[] : written(value).split('\n');
    return [`${key}:`, ...lines.map((line) => `  ${line}`), ''].join('\n');
  }).join('\n');
}
