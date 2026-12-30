import { relative, resolve } from 'node:path';
import { isOutside } from '../lib/outside-address.js';
import { verdictOn, watchOutside, type AllowedCall } from '../lib/outside-calls.js';
import { workersRunning } from '../lib/test-runs.js';
import { layerWhat, type Tier } from '../lib/timings.js';
import { ALLOWED_OUTSIDE, REFUSED_IN } from './outside-list.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');

export interface OutsideJudged {
  allowed: readonly AllowedCall[];
  refuses: boolean;
  isOutside: (ip: string, port: number) => boolean;
  seen?: () => void;
  say: (line: string) => void;
}

export interface LayerWatched { layer: Tier; workspace: string; runs: string; parent: string | undefined; pid: () => number | undefined }

export const judgedAs = (layer: Tier): OutsideJudged => ({
  allowed: ALLOWED_OUTSIDE,
  refuses: REFUSED_IN.includes(layer),
  isOutside,
  say: (line) => { process.stderr.write(`${line}\n`); },
});

const REFUSED = 'so it does not pass: switch the call off, serve it from a cache, or name it in tests/tiers/outside-list.ts with why';
const REPORTED = 'which is reported, not refused, in this layer';

export function watchLayerOutside({ layer, workspace, runs, parent, pid }: LayerWatched, judged: OutsideJudged): () => boolean {
  const watch = watchOutside({
    roots: () => { const root = pid(); return root === undefined ? [] : [root]; },
    parent,
    workers: () => new Map([...workersRunning(runs)].map(([worker, path]) => [worker, relative(CHECKOUT, path)])),
    outside: judged.isOutside,
    ...(judged.seen ? { seen: judged.seen } : {}),
  });
  return () => {
    watch.stop();
    const { allowed, refused } = verdictOn(layer, watch.calls(), judged.allowed);
    if (refused.length > 0) judged.say([`${layerWhat(layer, workspace)} reached outside this computer, ${judged.refuses ? REFUSED : REPORTED}`, ...refused.map((line) => `  ${line}`)].join('\n'));
    if (allowed.length > 0) judged.say(allowed.map((line) => `  ${line}`).join('\n'));
    return judged.refuses && refused.length > 0;
  };
}
