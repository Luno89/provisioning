import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAILING_MARKER, lastLines, outcomeOf, outcomeText } from './failure-evidence.js';

export interface Stoppable { stop(signal?: NodeJS.Signals): void }

export class RunTracker {
  private heard: NodeJS.Signals | undefined;
  private readonly inFlight = new Map<string, { run: Stoppable; evidence?: string | undefined }>();

  stoppedBy(): NodeJS.Signals | undefined {
    return this.heard;
  }

  track(log: string, run: Stoppable, evidence?: string): () => void {
    this.inFlight.set(log, { run, evidence });
    return () => { this.inFlight.delete(log); };
  }

  trackChild(log: string, child: { kill(signal?: NodeJS.Signals): boolean }, evidence?: string): () => void {
    return this.track(log, { stop: (signal) => { child.kill(signal); } }, evidence);
  }

  stopAll(signal: NodeJS.Signals): void {
    this.heard ??= signal;
    for (const [log, { run, evidence }] of this.inFlight) {
      appendFileSync(log, `── ${outcomeText(outcomeOf({ code: null, signal: null, stoppedBy: signal }, lastLines(readFileSync(log, 'utf8'), 20)))}`);
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        writeFileSync(join(evidence, FAILING_MARKER), '');
      }
      run.stop(signal);
    }
    this.inFlight.clear();
  }
}

export function endedFooter(log: string, code: number | null, signal: NodeJS.Signals | null): string {
  return `── ${outcomeText(outcomeOf({ code, signal }, lastLines(readFileSync(log, 'utf8'), 20)))}`;
}

export const runs = new RunTracker();
