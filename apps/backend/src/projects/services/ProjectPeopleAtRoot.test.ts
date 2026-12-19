import { describe, expect, it } from 'vitest';
import { ProjectPeopleAtRoot } from './ProjectPeopleAtRoot.js';

const place = { rootUrl: 'https://root.example', instanceId: 'inst-1', token: async () => 'service-token' };

const refusedWith = (err: Error): { people: ProjectPeopleAtRoot; told: unknown[] } => {
  const told: unknown[] = [];
  const people = new ProjectPeopleAtRoot(place, (failure) => told.push(failure), async () => { throw err; });
  return { people, told };
};

describe('a project\'s people asked of root when root cannot be reached', () => {
  it('says root cannot be reached with the connection\'s own code, and tells the dependency watch once', async () => {
    const err = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { code: 'ECONNREFUSED' }) });
    const { people, told } = refusedWith(err);

    expect(await people.list('p1')).toEqual({ ok: false, status: 503, error: 'root cannot be reached: fetch failed: ECONNREFUSED' });
    expect(told).toEqual([err]);
  });

  it('says the cause\'s message when the cause names no code', async () => {
    const { people } = refusedWith(new TypeError('fetch failed', { cause: new Error('certificate has expired') }));

    expect(await people.invite('p1', 'Shop', 'ana@example.com')).toEqual({ ok: false, status: 503, error: 'root cannot be reached: fetch failed: certificate has expired' });
  });

  it('says the failure alone when it carries no cause', async () => {
    const { people } = refusedWith(new Error('the operation was aborted'));

    expect(await people.remove('p1', 'u2')).toEqual({ ok: false, status: 503, error: 'root cannot be reached: the operation was aborted' });
  });
});
