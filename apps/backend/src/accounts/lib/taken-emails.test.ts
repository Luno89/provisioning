import { describe, expect, it } from 'vitest';
import { accountsLeftWithoutEmail } from './taken-emails.js';

const people = (...emails: string[]) => emails.map((email) => ({ email }));

describe('accounts left without an email, as a release from before that could happen meets them', () => {
  it('are no trouble while every account has one', () => {
    expect(accountsLeftWithoutEmail(people('ann@example.com', 'bo@example.com'))).toBeUndefined();
    expect(accountsLeftWithoutEmail([])).toBeUndefined();
  });

  it('are no trouble while there is one, which the earlier rule of one account per email still takes', () => {
    expect(accountsLeftWithoutEmail(people('', 'bo@example.com'))).toBeUndefined();
  });

  it('are what that release cannot start on once there are two, saying how many and why', () => {
    expect(accountsLeftWithoutEmail(people('', 'bo@example.com', '', ''))).toBe(
      '3 accounts have no current email, since someone else took the address each of them had. A release from before that could happen keeps one account per email, the empty one included, so it cannot start on these',
    );
  });
});
