import { ignore } from '@koala/engine-core/failures';
import { SEVERITY_OF, signalId, type PoisoningSignal } from './poisoning.js';

export const REFUSED_OFTEN = 10;
const PLACES_NAMED = 5;

const RUN_NOTE = 'koala.dev/run-id';
const OWNER_NOTE = 'koala.dev/owner-id';
const AGENT_NOTE = 'koala.dev/agent-slug';

export interface Sandbox {
  uid: string;
  runId: string;
  ownerId: string;
  agentSlug: string;
  since: string;
}

export type SharedBy = { kind: 'tree' | 'conversation'; id: string };

export interface ProxyLine {
  stamp: string;
  from: string;
  to: string;
  verdict: 'allowed' | 'refused' | 'asked who';
}

export interface Refusals {
  sandbox: Sandbox;
  times: number;
  to: { to: string; times: number }[];
}

export const sandboxNotes = (workspace: { runId: string; ownerId: string; agent: string }): Record<string, string> => ({
  [RUN_NOTE]: workspace.runId,
  [OWNER_NOTE]: workspace.ownerId,
  [AGENT_NOTE]: workspace.agent,
});

const LINE = /^(\S+T\S+?)(?:\.(\d+))?(Z|[+-]\d\d:\d\d) (\{.*\})$/;
const PROXY_AUTHENTICATION_REQUIRED = 407;

function requestIn(text: string): { from: string; host: string; port: string; verdict: string; status: number } | undefined {
  try {
    const said = JSON.parse(text) as Record<string, unknown>;
    const { from, host, port, verdict, status } = said;
    return typeof from === 'string' && typeof host === 'string' && typeof port === 'string' && typeof verdict === 'string' && typeof status === 'number'
      ? { from, host, port, verdict, status }
      : undefined;
  } catch (error) {
    return ignore('a line squid cut short, or wrote about itself, is no request of a sandbox')(error);
  }
}

export function proxyLineOf(line: string): ProxyLine | undefined {
  const parts = LINE.exec(line);
  const request = parts ? requestIn(parts[4]!) : undefined;
  if (!parts || !request) return undefined;
  const second = new Date(`${parts[1]}${parts[3]}`).toISOString().slice(0, 19);
  return {
    stamp: `${second}.${(parts[2] ?? '').padEnd(9, '0')}Z`,
    from: request.from,
    to: `${request.host}:${request.port}`,
    verdict: !request.verdict.startsWith('TCP_DENIED') ? 'allowed' : request.status === PROXY_AUTHENTICATION_REQUIRED ? 'asked who' : 'refused',
  };
}

interface ListedPod {
  metadata: { uid: string; creationTimestamp: string; annotations?: Record<string, string> };
}

export function sandboxAt(listed: string, stamp: string): Sandbox | undefined {
  const there = (JSON.parse(listed) as { items: ListedPod[] }).items
    .filter(({ metadata }) => Date.parse(metadata.creationTimestamp) <= Date.parse(stamp))
    .sort((a, b) => b.metadata.creationTimestamp.localeCompare(a.metadata.creationTimestamp));
  const [newest] = there;
  const notes = newest?.metadata.annotations;
  if (!newest || !notes?.[RUN_NOTE] || !notes[OWNER_NOTE] || !notes[AGENT_NOTE]) return undefined;
  return { uid: newest.metadata.uid, runId: notes[RUN_NOTE], ownerId: notes[OWNER_NOTE], agentSlug: notes[AGENT_NOTE], since: newest.metadata.creationTimestamp };
}

interface Counted {
  refused: Map<string, number>;
  asked: Map<string, number>;
  told: Set<string>;
}

const sum = (counts: ReadonlyMap<string, number>): number => [...counts.values()].reduce((all, one) => all + one, 0);

export class RefusalCount {
  private readonly sandboxes = new Map<string, Counted>();

  heard(sandbox: Sandbox, line: ProxyLine, shared: boolean): Refusals | undefined {
    const counted: Counted = this.sandboxes.get(sandbox.uid) ?? { refused: new Map(), asked: new Map(), told: new Set() };
    this.sandboxes.set(sandbox.uid, counted);
    if (line.verdict === 'allowed') {
      counted.asked.delete(line.to);
      return undefined;
    }
    if (counted.told.has(line.to) || (!shared && counted.told.size > 0)) return undefined;
    const counts = line.verdict === 'refused' ? counted.refused : counted.asked;
    counts.set(line.to, (counts.get(line.to) ?? 0) + 1);
    const times = sum(counted.refused) + sum(counted.asked);
    if (times < REFUSED_OFTEN) return undefined;
    const places = [...new Set([...counted.refused.keys(), ...counted.asked.keys()])];
    const to = places.map((place) => ({ to: place, times: (counted.refused.get(place) ?? 0) + (counted.asked.get(place) ?? 0) })).sort((a, b) => b.times - a.times || a.to.localeCompare(b.to));
    for (const place of places) counted.told.add(place);
    counted.refused.clear();
    counted.asked.clear();
    return { sandbox, times, to };
  }
}

export function refusedSignal(refusals: Refusals, shared: SharedBy | undefined, at: string): PoisoningSignal {
  const { sandbox, times, to } = refusals;
  const whose = shared ? `the sandbox ${shared.kind} ${shared.id}'s runs share` : `the sandbox of run ${sandbox.runId} (${sandbox.agentSlug})`;
  const named = to.slice(0, PLACES_NAMED).map((place) => `${place.to} (${place.times})`).join(', ');
  const places = to.map((place) => place.to).sort().join(' ');
  return {
    id: signalId(shared ? sandbox.uid : sandbox.runId, { kind: 'refused-out', ...(shared ? { host: places } : {}) }, 'egress-proxy'),
    ownerId: sandbox.ownerId,
    kind: 'refused-out',
    severity: SEVERITY_OF['refused-out'],
    state: 'open',
    at,
    readsKey: sandbox.runId,
    runId: sandbox.runId,
    agentSlug: sandbox.agentSlug,
    tool: 'egress-proxy',
    said: `${whose} was refused ${times} times by the egress proxy: ${named}${to.length > PLACES_NAMED ? ` and ${to.length - PLACES_NAMED} more` : ''}`,
    ...(shared?.kind === 'conversation' ? { conversationId: shared.id } : {}),
  };
}
