import { describe, expect, it } from 'vitest';
import { heardDownload, RATE_REPORTS, STALLED_REPORTS, worthTelling, type DownloadHeard } from './download-progress.js';

const line = (done: number, t: number, file = 'a.safetensors') => `koala-download-progress ${JSON.stringify({ done, total: 1000, file, t })}\n`;
const heardAll = (chunks: readonly string[]): DownloadHeard => chunks.reduce<DownloadHeard>((heard, chunk) => heardDownload(heard, chunk), { pending: '', reports: [] });

describe('a model download as the person sees it', () => {
  it('waits for a whole line before reading a report', () => {
    const whole = line(100, 1);
    expect(heardAll([whole.slice(0, 15)]).shown).toBeUndefined();
    expect(heardAll([whole.slice(0, 15), whole.slice(15)]).shown).toEqual({ done: 100, total: 1000, file: 'a.safetensors', bytesPerSecond: 0, stalled: false });
  });

  it('reads the rate over its last reports, not since the start', () => {
    const steady = Array.from({ length: RATE_REPORTS + 1 }, (_, at) => line(500 + at * 10, 100 + at));
    expect(heardAll([line(0, 1), line(400, 2), ...steady]).shown?.bytesPerSecond).toBe(10);
  });

  it('takes no report twice, as a log followed again repeats what it said', () => {
    expect(heardAll([line(100, 1), line(200, 2), line(100, 1), line(200, 2)]).shown).toMatchObject({ done: 200, bytesPerSecond: 100 });
  });

  it('is stalled once its bytes have not moved over its last reports, and not before', () => {
    const before = Array.from({ length: STALLED_REPORTS }, (_, at) => line(300, 10 + at));
    expect(heardAll([line(100, 1), ...before]).shown?.stalled).toBe(false);
    expect(heardAll([line(100, 1), ...before, line(300, 10 + STALLED_REPORTS)]).shown).toMatchObject({ stalled: true, bytesPerSecond: 0 });
  });

  it('is worth telling the person on each whole percent, a new file, stalling or moving again, and finishing, not on every report', () => {
    const shown = { done: 100, total: 1000, file: 'a', bytesPerSecond: 10, stalled: false };
    expect(worthTelling(undefined, shown)).toBe(true);
    expect(worthTelling(shown, { ...shown, done: 109, bytesPerSecond: 12 })).toBe(false);
    expect(worthTelling(shown, { ...shown, done: 110 })).toBe(true);
    expect(worthTelling(shown, { ...shown, file: 'b' })).toBe(true);
    expect(worthTelling(shown, { ...shown, stalled: true })).toBe(true);
    expect(worthTelling({ ...shown, done: 995 }, { ...shown, done: 1000 })).toBe(true);
  });

  it('is never stalled once it has every byte', () => {
    const finished = Array.from({ length: STALLED_REPORTS + 1 }, (_, at) => line(1000, 10 + at, ''));
    expect(heardAll(finished).shown?.stalled).toBe(false);
  });
});
