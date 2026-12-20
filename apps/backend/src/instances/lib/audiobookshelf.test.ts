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
    { id: 'a1', username: 'koala', email: null },
    { id: 'a2', username: 'lee@example.com', email: 'lee@example.com' },
    { id: 'a3', username: 'Sam', email: 'sam@example.com' },
  ];

  it('is the one root\'s sign-in made under their email, as its username or its address', () => {
    expect(audiobookshelfAccountOf(accounts, 'lee@example.com')?.id).toBe('a2');
    expect(audiobookshelfAccountOf(accounts, 'sam@example.com')?.id).toBe('a3');
  });

  it('is none for someone who never signed in to it', () => {
    expect(audiobookshelfAccountOf(accounts, 'dee@example.com')).toBeUndefined();
  });
});
