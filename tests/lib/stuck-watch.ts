import { readTree, treeSaid, type Roots } from './process-tree.js';
import { judging, signsBetween, STUCK, type Judging, type TreeRead, type Watched } from './stuck.js';
import { runsDir, waitingAmong } from './test-runs.js';

export interface Ended { how: 'stuck' | 'limit'; line: string; evidence: string[] }

export interface Activity { key: string; watched: Watched; since?: number }

export interface StuckWatchOptions {
  watched: Watched | (() => Activity);
  roots: () => readonly number[] | Roots;
  runs?: string | (() => string);
  lookEveryMs?: number;
  clock?: (() => number) | undefined;
  say: (line: string) => void;
  ended: (ended: Ended) => void;
}

export interface StuckWatch { stop(): void }

export function watchStuck(options: StuckWatchOptions): StuckWatch {
  const { watched, runs = runsDir } = options;
  const look = (): TreeRead => {
    const tree = readTree(options.roots(), options.clock?.());
    const waiting = waitingAmong(typeof runs === 'function' ? runs() : runs, tree.processes.map((one) => one.pid));
    return waiting === undefined ? tree : { ...tree, waiting };
  };
  const current = (): Activity => (typeof watched === 'function' ? watched() : { key: '', watched });
  const from = (now: TreeRead, activity: Activity): TreeRead => (activity.since === undefined ? now : { ...now, at: Math.min(now.at, activity.since) });
  let doing = current();
  let judge: Judging = judging(doing.watched);
  let before = from(look(), doing);
  let counted = 0;
  let over = false;
  let timer: NodeJS.Timeout | undefined;
  const lookAgain = (): void => {
    const { flatAtLeast, limit } = doing.watched;
    const every = options.lookEveryMs ?? Math.min(STUCK.lookEveryMs, (flatAtLeast * 1000) / 2);
    timer = setTimeout(read, limit ? Math.min(every, Math.max(limit.seconds * 1000 - counted, 1)) : every);
  };
  const read = (): void => {
    if (over) return;
    const now = look();
    const moved = current();
    if (moved.key !== doing.key) {
      doing = moved;
      judge = judging(moved.watched);
      before = from(now, moved);
      counted = 0;
      lookAgain();
      return;
    }
    const signs = signsBetween(before, now);
    if (signs.waiting === undefined) counted += signs.ms;
    const judged = judge.read(signs);
    before = now;
    for (const line of judged.said) options.say(line);
    const line = judged.stuck ?? judged.stopped;
    if (line === undefined) {
      lookAgain();
      return;
    }
    over = true;
    options.ended({ how: judged.stuck === undefined ? 'limit' : 'stuck', line, evidence: treeSaid(now) });
  };
  lookAgain();
  return {
    stop() {
      over = true;
      clearTimeout(timer);
    },
  };
}

export function holdsOpen(): string[] {
  const counts = new Map<string, number>();
  for (const kind of process.getActiveResourcesInfo()) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return counts.size === 0 ? [] : [`  what keeps process ${process.pid} running: ${[...counts].map(([kind, count]) => `${count} ${kind}`).join(', ')}`];
}

export const withHeldOpen = (ended: Ended): Ended => ({ ...ended, evidence: [...ended.evidence, ...holdsOpen()] });

export const stuckSaid = (ended: Ended): string =>
  [ended.line, ...(ended.evidence.length > 0 ? ['its processes when it was stopped:', ...ended.evidence] : ['it had no process left to read when it was stopped'])].join('\n');
