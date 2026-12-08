import { appendFileSync, readFileSync } from 'node:fs';
import { lastLines, outcomeOf, outcomeText } from './failure-evidence.js';

let heard: NodeJS.Signals | undefined;
export const stoppedByNow = (): NodeJS.Signals | undefined => heard;

const inFlight = new Map<string, { stop(signal?: NodeJS.Signals): void }>();

export function trackRun(log: string, run: { stop(signal?: NodeJS.Signals): void }): () => void {
  inFlight.set(log, run);
  return () => { inFlight.delete(log); };
}

export function endedFooter(log: string, code: number | null, signal: NodeJS.Signals | null): string {
  return `── ${outcomeText(outcomeOf({ code, signal }, lastLines(readFileSync(log, 'utf8'), 20)))}`;
}

export function stopTracked(signal: NodeJS.Signals): void {
  heard ??= signal;
  for (const [log, run] of inFlight) {
    appendFileSync(log, `── ${outcomeText(outcomeOf({ code: null, signal: null, stoppedBy: signal }, lastLines(readFileSync(log, 'utf8'), 20)))}`);
    run.stop(signal);
  }
  inFlight.clear();
}
