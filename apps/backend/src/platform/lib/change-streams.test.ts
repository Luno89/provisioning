import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keptInTheFake, watchedCollection } from '../testing/watched-collection.js';
import { watchingAll, watchWrites } from './change-streams.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const watched = () => watchedCollection<{ id: string }>('deployments');

beforeEach(async () => { await keptInTheFake('deployments'); });

describe('following writes to a collection', () => {
  it('is ready once the stream answers, hands over each written record, and opens again after the last token when the stream fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { collection, streams, opened } = watched();
    const heard: string[] = [];
    const watching = watchWrites(() => collection, { status: 'deploying' }, (doc) => heard.push(doc.id), 1_000);
    expect(opened).toEqual([{ pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, 'fullDocument.status': 'deploying' } }], options: { fullDocument: 'required' } }]);
    streams[0]!.emit('resumeTokenChanged', { _data: 't1' });
    await watching.ready;
    streams[0]!.emit('change', { operationType: 'insert', fullDocument: { id: 'shop' } });
    streams[0]!.emit('change', { operationType: 'delete' });
    expect(heard).toEqual(['shop']);

    streams[0]!.emit('error', new Error('connection reset'));
    expect(streams[0]!.closed).toBe(1);
    expect(warn).toHaveBeenCalledWith('[change-streams] following deployments stopped (connection reset); opening it again in 1 s');
    await vi.advanceTimersByTimeAsync(499);
    expect(opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(501);
    expect(opened[1]).toMatchObject({ options: { fullDocument: 'required', startAfter: { _data: 't1' } } });

    await watching.close();
    expect(streams[1]!.closed).toBe(1);
    streams[1]!.emit('error', new Error('after close'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(opened).toHaveLength(2);
  });

  it('follows records matching any of several conditions on the written record', () => {
    const { collection, opened } = watched();
    void watchWrites(() => collection, { $or: [{ install: { $exists: true } }, { move: { $exists: true } }] }, () => undefined);
    expect(opened).toEqual([{ pipeline: [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] }, $or: [{ 'fullDocument.install': { $exists: true } }, { 'fullDocument.move': { $exists: true } }] } }], options: { fullDocument: 'required' } }]);
  });

  it('is ready when every one of several is', async () => {
    const one = watched();
    const two = watched();
    const both = watchingAll([watchWrites(() => one.collection, {}, () => undefined), watchWrites(() => two.collection, {}, () => undefined)]);
    let ready = false;
    void both.ready.then(() => { ready = true; });
    one.streams[0]!.emit('resumeTokenChanged', {});
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toBe(false);
    two.streams[0]!.emit('resumeTokenChanged', {});
    await both.ready;
    await both.close();
    expect([one.streams[0]!.closed, two.streams[0]!.closed]).toEqual([1, 1]);
  });
});
