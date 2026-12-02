import type { RunSource } from './quiet-follow.js';
import { layerEndings, progressLines, type RunStatus } from './test-runs.js';

export const REDRAW_MS = 1000;

export interface ProgressSource extends RunSource { ended: () => RunStatus[] }
export interface ProgressOptions { group: string; redraw: boolean }
export interface ProgressFollow { say: (line: string) => void; stop: () => void }

export function followProgress(source: ProgressSource, write: (text: string) => void, options: ProgressOptions): ProgressFollow {
  const runs = (): RunStatus[] => {
    const live = source.runs().filter((run) => run.group === options.group);
    const livePids = new Set(live.map((run) => run.pid));
    return [...source.ended().filter((run) => run.group === options.group && !livePids.has(run.pid)), ...live];
  };
  let drawn = 0;
  let seen = runs();

  const erase = (): string => (drawn > 0 ? `\x1b[${drawn}A\x1b[0J` : '');
  const draw = (above = ''): void => {
    seen = runs();
    const lines = progressLines(seen, Date.now());
    write(`${erase()}${above}${lines.length > 0 ? `${lines.join('\n')}\n` : ''}`);
    drawn = lines.length;
  };
  const tellEndings = (): void => {
    const now = runs();
    for (const line of layerEndings(seen, now)) write(`${line}\n`);
    seen = now;
  };

  if (options.redraw) draw();
  const unwatch = source.changes(() => (options.redraw ? draw() : tellEndings()));
  const ticking = options.redraw ? setInterval(() => draw(), REDRAW_MS) : undefined;
  return {
    say: (line) => (options.redraw ? draw(`${line}\n`) : write(`${line}\n`)),
    stop: () => {
      unwatch();
      if (ticking) clearInterval(ticking);
    },
  };
}
