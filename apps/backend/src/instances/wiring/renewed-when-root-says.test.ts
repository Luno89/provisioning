import { describe, expect, it } from 'vitest';
import type { PersonThroughRoot, SessionsRenewed } from '../../platform/index.js';
import { renewedWhenRootSays } from './instances.js';

const root: Pick<PersonThroughRoot, 'renew'> = { renew: async () => 'kept' };

const sessionsAsked = (failing: string[] = []) => {
  const asked: string[] = [];
  return {
    asked,
    sessions: {
      renewOf: async (sub: string, through: Pick<PersonThroughRoot, 'renew'>): Promise<SessionsRenewed> => {
        expect(through).toBe(root);
        asked.push(sub);
        if (failing.includes(sub)) throw new Error('the sessions could not be read');
        return { renewed: [], ended: [], kept: [] };
      },
    },
  };
};

const settledSoon = () => new Promise((done) => { setImmediate(done); });

describe('a Koala told by root whose access here changed', () => {
  it('renews the sessions of each person root named, through root', async () => {
    const { asked, sessions } = sessionsAsked();
    const said: string[] = [];
    renewedWhenRootSays(sessions, root, (line) => said.push(line))({ people: ['bo', 'cy'] });
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy']);
    expect(said).toEqual([]);
  });

  it('says so when root named people it cannot read, renewing no one, and says whose sessions could not be renewed', async () => {
    const { asked, sessions } = sessionsAsked(['cy']);
    const said: string[] = [];
    const heard = renewedWhenRootSays(sessions, root, (line) => said.push(line));
    heard({ people: [7] });
    heard(undefined);
    expect(asked).toEqual([]);
    heard({ people: ['bo', 'cy'] });
    await settledSoon();
    expect(asked).toEqual(['bo', 'cy']);
    expect(said).toEqual([
      '[sign-in] root said whose access here changed in a form this Koala cannot read ({"people":[7]}); each of them sees the change at their next renewal',
      '[sign-in] root said whose access here changed in a form this Koala cannot read (undefined); each of them sees the change at their next renewal',
      '[sign-in] cy\'s sessions here could not be renewed (the sessions could not be read); they see the change at their next renewal',
    ]);
  });
});
