import { describe, expect, it } from 'vitest';
import { audiobookshelfAccountOf, audiobookshelfTypeOf } from './audiobookshelf.js';

describe('Audiobookshelf\'s account type from the groups root sends it', () => {
  it('takes the highest of admin, user and guest the groups name, as Audiobookshelf does at its own sign-in', () => {
    expect(audiobookshelfTypeOf(['user'])).toBe('user');
    expect(audiobookshelfTypeOf(['guest', 'Admin'])).toBe('admin');
    expect(audiobookshelfTypeOf(['guest'])).toBe('guest');
    expect(audiobookshelfTypeOf('user')).toBe('user');
  });

  it('names no type for groups that hold none of them', () => {
    expect(audiobookshelfTypeOf(['root'])).toBeUndefined();
    expect(audiobookshelfTypeOf([])).toBeUndefined();
  });
});

describe('which Audiobookshelf account is a person\'s', () => {
  const accounts = [
    { id: 'a1', username: 'koala', email: null, hasOpenIDLink: false },
    { id: 'a2', username: 'lee@example.com', email: 'lee@example.com', hasOpenIDLink: true },
    { id: 'a3', username: 'Sam', email: 'sam@example.com', hasOpenIDLink: true },
  ];
  const known = ['lee@example.com', 'sam@example.com', 'dee@example.com'];

  it('is the one root\'s sign-in made under their email, as its username or its address', () => {
    expect(audiobookshelfAccountOf(accounts, 'lee@example.com', known)).toEqual({ account: accounts[1] });
    expect(audiobookshelfAccountOf(accounts, 'sam@example.com', known)).toEqual({ account: accounts[2] });
  });

  it('is none for someone who never signed in to it, when every account made through root is someone this Koala knows', () => {
    expect(audiobookshelfAccountOf(accounts, 'dee@example.com', known)).toEqual({ none: true });
  });

  it('cannot be told when an account made through root is under an email this Koala knows nobody by, as after an email changed at root, and names those accounts', () => {
    const changed = ['lee@example.org', 'sam@example.com', 'dee@example.com'];
    expect(audiobookshelfAccountOf(accounts, 'lee@example.org', changed)).toEqual({ unsure: ['lee@example.com'] });
    expect(audiobookshelfAccountOf(accounts, 'sam@example.com', changed)).toEqual({ account: accounts[2] });
  });
});
