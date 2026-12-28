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
    { id: 'a1', username: 'koala', email: null, hasOpenIDLink: false, isActive: true },
    { id: 'a2', username: 'lee@example.com', email: 'lee@example.com', hasOpenIDLink: true, isActive: true },
    { id: 'a3', username: 'Sam', email: 'sam@example.com', hasOpenIDLink: true, isActive: true },
  ];
  const known = ['lee@example.com', 'sam@example.com', 'dee@example.com'];

  it('is the one root\'s sign-in made under their email, as its username or its address', () => {
    expect(audiobookshelfAccountOf(accounts, { emails: ['lee@example.com'] }, known, 'close')).toEqual({ account: accounts[1] });
    expect(audiobookshelfAccountOf(accounts, { emails: ['Sam@example.com'] }, known, 'close')).toEqual({ account: accounts[2] });
  });

  it('is none for someone who never signed in to it, when every account made through root is someone this Koala knows', () => {
    expect(audiobookshelfAccountOf(accounts, { emails: ['dee@example.com'] }, known, 'close')).toEqual({ none: true });
  });

  it('cannot be told when an account made through root is under an email this Koala knows nobody by, as after an email changed at root, and names those accounts', () => {
    const changed = ['lee@example.org', 'sam@example.com', 'dee@example.com'];
    expect(audiobookshelfAccountOf(accounts, { emails: ['lee@example.org'] }, changed, 'close')).toEqual({ unsure: ['lee@example.com'] });
    expect(audiobookshelfAccountOf(accounts, { emails: ['sam@example.com'] }, changed, 'close')).toEqual({ account: accounts[2] });
  });

  it('is theirs under an email they had before it changed at root, and under any email once Koala knows which account it is', () => {
    expect(audiobookshelfAccountOf(accounts, { emails: ['lee@example.org', 'lee@example.com'] }, known, 'close')).toEqual({ account: accounts[1] });
    expect(audiobookshelfAccountOf(accounts, { emails: ['lee@example.org'], account: 'a2' }, known, 'close')).toEqual({ account: accounts[1] });
  });

  it('is not one Audiobookshelf made itself under their email, which root signs nobody in to', () => {
    const own = [{ id: 'local', username: 'dee@example.com', email: null, hasOpenIDLink: false, isActive: true }];
    expect(audiobookshelfAccountOf(own, { emails: ['dee@example.com'] }, known, 'close')).toEqual({ none: true });
  });

  it('is never one known to be somebody else\'s, though they now have the email it was made under', () => {
    expect(audiobookshelfAccountOf(accounts, { emails: ['lee@example.com'], othersAccounts: ['a2'] }, known, 'close')).toEqual({ none: true });
    expect(audiobookshelfAccountOf(accounts, { emails: ['lee@example.com'], sharedEmails: ['lee@example.com'] }, known, 'admit')).toEqual({ undecided: ['lee@example.com'] });
  });

  it('cannot be told between two accounts under emails they had', () => {
    expect(audiobookshelfAccountOf(accounts, { emails: ['lee@example.com', 'sam@example.com'] }, known, 'close')).toEqual({ undecided: ['lee@example.com', 'sam@example.com'] });
  });

  describe('beside a disabled account this Koala knows nobody by, as one of somebody removed long ago', () => {
    const withGone = [...accounts, { id: 'a4', username: 'gone@example.com', email: 'gone@example.com', hasOpenIDLink: true, isActive: false }];

    it('is none to close, since a disabled one is closed already', () => {
      expect(audiobookshelfAccountOf(withGone, { emails: ['dee@example.com'] }, known, 'close')).toEqual({ none: true });
    });

    it('is none to let back in or remove for someone every email of whose this Koala kept, and cannot be told for someone who may have had that one', () => {
      expect(audiobookshelfAccountOf(withGone, { emails: ['dee@example.com'], everyEmailKept: true }, known, 'admit')).toEqual({ none: true });
      expect(audiobookshelfAccountOf(withGone, { emails: ['dee@example.com'], everyEmailKept: true }, known, 'remove')).toEqual({ none: true });
      expect(audiobookshelfAccountOf(withGone, { emails: ['dee@example.com'] }, known, 'admit')).toEqual({ unsure: ['gone@example.com'] });
    });

    it('cannot be told to close while an account under an email nobody here has is still open, since the person may have changed theirs since', () => {
      const open = withGone.map((account) => (account.id === 'a4' ? { ...account, isActive: true } : account));
      expect(audiobookshelfAccountOf(open, { emails: ['dee@example.com'], everyEmailKept: true }, known, 'close')).toEqual({ unsure: ['gone@example.com'] });
      expect(audiobookshelfAccountOf(open, { emails: ['dee@example.com'], everyEmailKept: true }, known, 'admit')).toEqual({ none: true });
    });
  });
});
