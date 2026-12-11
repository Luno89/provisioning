import { describe, expect, it } from 'vitest';
import { wipeScoped } from './wipe.js';

const OWN = ['admin', 'local'];
const NAMES = ['local', 'k2b-orders', 'k1a-people', 'admin', 'someone-elses', 'k1a-audit'];

describe('what a wipe takes from a service', () => {
  it('is every name a stamp begins, in order, never the service\'s own', () => {
    expect(wipeScoped({ mark: 'k1a' }, 'drop every database', ['k1a-audit'])(NAMES)).toEqual(['k1a-people']);
    expect(wipeScoped({ mark: 'k1a' }, 'drop every database', OWN)(NAMES)).toEqual(['k1a-audit', 'k1a-people']);
  });

  it('is everything but the service\'s own when no stamp scopes it', () => {
    expect(wipeScoped({}, 'drop every database', OWN)(NAMES)).toEqual(['k1a-audit', 'k1a-people', 'k2b-orders', 'someone-elses']);
  });

  it('is everything for a service that keeps nothing of its own', () => {
    expect(wipeScoped({}, 'remove every route')(['b', 'a'])).toEqual(['a', 'b']);
  });

  it('is refused at once for an empty stamp, which would take everything, saying what it would take', () => {
    expect(() => wipeScoped({ mark: '' }, 'remove every route')).toThrow('a wipe scoped by an empty stamp would remove every route; name the stamp, or no scope to wipe everything');
  });
});
