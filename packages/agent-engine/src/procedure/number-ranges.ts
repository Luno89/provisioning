import type { RunBudget } from '../runtime/run.js';
import type { NumberSetting } from './settings-schema.js';

export const REPLY_CEILING = { type: 'integer', title: 'Reply ceiling', minimum: 256 } as const satisfies NumberSetting;

export const QUIET_MINUTES = { type: 'integer', title: 'The number of quiet minutes', minimum: 1 } as const satisfies NumberSetting;

const limit = (title: string) => ({ type: 'integer', title, minimum: 0 }) as const satisfies NumberSetting;

export const RUN_LIMITS: Readonly<Record<keyof RunBudget, NumberSetting & { title: string }>> = {
  maxRounds: limit('Rounds'),
  maxToolCalls: limit('Tool calls'),
  maxTokens: limit('Tokens'),
  maxWallClockMs: limit('Time (ms)'),
  maxDepth: limit('Delegation depth'),
  maxChildRuns: limit('Child runs'),
};
