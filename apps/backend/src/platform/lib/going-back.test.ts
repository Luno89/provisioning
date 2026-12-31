import { describe, expect, it } from 'vitest';
import { namesUnderstood, whyNotBack, type OneWayChange } from './going-back.js';

const change = (name: string, made: string | undefined, asked: string[] = []): OneWayChange => ({
  name,
  made: async () => {
    asked.push(name);
    return made;
  },
});

describe('whether a release can run the data root holds now', () => {
  it('may be gone back to when no change it does not understand was made here', async () => {
    expect(await whyNotBack([change('accounts-without-an-email', undefined), change('shares-for-members', undefined)], [])).toEqual([]);
  });

  it('is refused for each change made here that it does not understand, in the words of each', async () => {
    const reasons = await whyNotBack([change('accounts-without-an-email', '2 accounts have no current email'), change('shares-for-members', undefined), change('runs-dated', 'every run is dated')], []);
    expect(reasons).toEqual(['2 accounts have no current email', 'every run is dated']);
  });

  it('is never asked about a change it understands, made here or not', async () => {
    const asked: string[] = [];
    const reasons = await whyNotBack([change('accounts-without-an-email', '2 accounts have no current email', asked), change('runs-dated', 'every run is dated', asked)], ['accounts-without-an-email']);
    expect(reasons).toEqual(['every run is dated']);
    expect(asked).toEqual(['runs-dated']);
  });
});

describe('the changes a release says it understands', () => {
  it('are none for a release from before any was named, which carries no list', () => {
    expect(namesUnderstood(undefined)).toEqual([]);
  });

  it('are the names in its list', () => {
    expect(namesUnderstood('["accounts-without-an-email", "runs-dated"]\n')).toEqual(['accounts-without-an-email', 'runs-dated']);
  });

  it('are refused when its list is anything but names, saying what it holds', () => {
    expect(() => namesUnderstood('{"accounts-without-an-email": true}')).toThrow('a release lists the one-way changes it understands as an array of names, not {"accounts-without-an-email": true}');
    expect(() => namesUnderstood('["ok", 3]')).toThrow('a release lists the one-way changes it understands as an array of names, not ["ok", 3]');
  });
});
