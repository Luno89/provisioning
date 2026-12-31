import { describe, expect, it } from 'vitest';
import { lockNotice } from './lock-notice.js';

describe('what a person\'s devices show when wrong passwords lock their account', () => {
  it('says how many tries, from where, for how long, and that they may want to change their password', () => {
    const told = lockNotice('password-locked', '203.0.113.7');
    expect(told.body).toContain('tried your Koala password 10 times from 203.0.113.7');
    expect(told.body).toContain('locked to other browsers for 15 minutes');
    expect(told.body).toContain('you may want to change your password');
    expect(told.tag).toBe('account-locked');
    expect(told.path).toBe('/#/account');
  });

  it('says so when the address is not known', () => {
    expect(lockNotice('password-locked', undefined).body).toContain('from an address we could not tell');
  });

  it('says how many wrong codes locked the account\'s codes, from where and for how long', () => {
    const told = lockNotice('codes-locked', '203.0.113.7');
    expect(told.body).toContain('A wrong code was entered for your Koala account 5 times from 203.0.113.7');
    expect(told.body).toContain('no code is accepted for 15 minutes');
    expect(told).toMatchObject({ title: 'Wrong codes were entered for your account', tag: 'codes-locked', path: '/#/account' });
  });
});
