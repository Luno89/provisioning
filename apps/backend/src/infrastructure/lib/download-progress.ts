import type { DownloadShown } from '../../platform/index.js';
import { downloadReportsIn, type DownloadReport } from './model-download-job.js';

export const RATE_REPORTS = 10;
export const STALLED_REPORTS = 30;

export interface DownloadHeard {
  pending: string;
  reports: DownloadReport[];
  shown?: DownloadShown | undefined;
}

function shownOf(reports: readonly DownloadReport[]): DownloadShown | undefined {
  const last = reports.at(-1);
  if (!last) return undefined;
  const from = reports[Math.max(0, reports.length - 1 - RATE_REPORTS)] ?? last;
  const seconds = last.t - from.t;
  const stillSince = reports[reports.length - 1 - STALLED_REPORTS];
  const stalled = last.done < last.total && stillSince !== undefined && stillSince.done === last.done;
  return { done: last.done, total: last.total, file: last.file, bytesPerSecond: seconds > 0 ? Math.round((last.done - from.done) / seconds) : 0, stalled };
}

const percent = (shown: DownloadShown): number => (shown.total > 0 ? Math.floor((shown.done / shown.total) * 100) : 0);

export function worthTelling(told: DownloadShown | undefined, now: DownloadShown): boolean {
  if (!told) return true;
  return percent(told) !== percent(now) || told.file !== now.file || told.stalled !== now.stalled || (now.done === now.total && told.done !== now.done);
}

export function heardDownload(heard: DownloadHeard, chunk: string): DownloadHeard {
  const text = heard.pending + chunk;
  const cut = text.lastIndexOf('\n') + 1;
  const latest = heard.reports.at(-1)?.t ?? -Infinity;
  const fresh = downloadReportsIn(text.slice(0, cut)).filter((report) => report.t > latest);
  if (fresh.length === 0) return { ...heard, pending: text.slice(cut) };
  const reports = [...heard.reports, ...fresh].slice(-(Math.max(RATE_REPORTS, STALLED_REPORTS) + 1));
  return { pending: text.slice(cut), reports, shown: shownOf(reports) };
}
