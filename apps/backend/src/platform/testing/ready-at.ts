import { Hopeless, waiting, type Waiting } from '@koala/provision';
import { readinessVerdict } from '../lib/readiness.js';
import type { Side } from './handoff.js';

export const readyAt = (at: Side, who = 'root') => async (): Promise<true | Waiting> => {
  const answer = await at('/api/ready');
  const verdict = readinessVerdict(answer.status, answer.body);
  if (verdict.state === 'hopeless') throw new Hopeless(`${who} is not ready and never will be: ${verdict.reason}`);
  return verdict.state === 'ready' ? true : waiting(`${who} waits on ${verdict.on}`);
};
