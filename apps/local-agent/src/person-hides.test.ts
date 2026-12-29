import { describe, expect, it } from 'vitest';
import { PersonHides } from './person-hides.js';

const settled = async (asked: Promise<unknown>): Promise<unknown> => {
  let said: unknown = 'still waiting';
  void asked.then((value) => { said = value; }, (err: Error) => { said = err.message; });
  await new Promise((next) => setImmediate(next));
  return said;
};

describe('the folders a person hid on this machine', () => {
  it('are waited for until Koala says them, never taken as none', async () => {
    const hides = new PersonHides();
    const asked = hides.now();
    expect(await settled(asked)).toBe('still waiting');
    hides.asking().told(['~/clients']);
    expect(await asked).toEqual(['~/clients']);
    expect(await hides.now()).toEqual(['~/clients']);
  });

  it('are waited for again once they may have changed, and only the answer to the last asking counts', async () => {
    const hides = new PersonHides();
    const first = hides.asking();
    const second = hides.asking();
    const asked = hides.now();
    first.told([]);
    expect(await settled(asked)).toBe('still waiting');
    second.told(['~/clients']);
    expect(await asked).toEqual(['~/clients']);
    hides.asking();
    expect(await settled(hides.now())).toBe('still waiting');
  });

  it('are said to be unknown, and why, when Koala could not say them, until it can', async () => {
    const hides = new PersonHides();
    hides.asking().failed(new Error('the machines could not be read'));
    await expect(hides.now()).rejects.toThrow('which folders you hid on this machine is not known, so nothing is started: the machines could not be read');
    hides.asking().told([]);
    expect(await hides.now()).toEqual([]);
  });
});
