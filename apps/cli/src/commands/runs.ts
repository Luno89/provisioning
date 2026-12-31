import { apiPath } from '@koala/engine-core/url-path';
import { koalaAsked, type Asks } from '../koalas.js';
import type { CliIo } from '../signed-in.js';
import { ON_A_KOALA, TAKES_A_KOALA, type Answer, type Command } from './command.js';

interface Turn {
  turnId: string;
  at: string;
  agentId?: string;
}

interface Ended {
  how: 'finished' | 'failed' | 'stopped' | 'revoked';
  reason?: string;
  by?: string;
  at: string;
}

const endingsOf = async (ask: Asks, turns: readonly Turn[]): Promise<Map<string, Ended>> => {
  if (turns.length === 0) return new Map();
  const { endings } = await ask<{ endings: Array<{ runId: string; ended?: Ended }> }>(apiPath`/engine/runs/endings?ids=${turns.map(({ turnId }) => turnId).join(',')}`);
  return new Map(endings.flatMap(({ runId, ended }) => (ended ? [[runId, ended] as const] : [])));
};

const howItIs = (ended: Ended | undefined): string => {
  if (!ended) return 'not ended';
  return `${ended.how}${ended.by ? ` by ${ended.by}` : ''}${ended.reason ? `: ${ended.reason}` : ''}`;
};

export async function runs(io: CliIo, address?: string | undefined): Promise<Answer> {
  const { ask } = await koalaAsked(io, address);
  const { turns } = await ask<{ turns: Turn[] }>('/turns');
  const endings = await endingsOf(ask, turns);
  return {
    record: turns.map(({ turnId, agentId, at }) => {
      const ended = endings.get(turnId);
      return { id: turnId, agent: agentId, startedAt: at, ...(ended ? { ended: { how: ended.how, reason: ended.reason, by: ended.by, at: ended.at } } : {}) };
    }),
    lines: turns.length ? turns.map(({ turnId, agentId, at }) => `${turnId}  ${agentId ?? 'an agent'}  started ${at}  ${howItIs(endings.get(turnId))}`) : ['Nothing ran there in the last day.'],
  };
}

export const RUNS: readonly Command[] = [
  { name: 'runs list', takes: TAKES_A_KOALA, about: 'what a Koala\'s agents ran in the last day, the newest 50, and how each ended', words: 0, options: ON_A_KOALA, run: (io, given) => runs(io, given.text('koala')) },
];
