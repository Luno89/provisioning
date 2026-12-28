import { describe, expect, it } from 'vitest';
import { accountRow, admitted, admitting, failing, freed, holding, leftToDo, owing, settled, stepsOwed, withEmails, type AppAccountRow } from './app-account-rows.js';

const fresh = (): AppAccountRow => accountRow({ id: 'books', ownerId: 'owner-1' }, 'cy');

describe('what is left to do to a person\'s account in an app', () => {
  it('is each step their revocation asks for, until it is done, and a repeat of the same revocation asks for nothing more', () => {
    const owed = owing(fresh(), ['disable', 'end-sessions'], 100);
    expect(stepsOwed(owed)).toEqual([{ step: 'disable', at: 100, overtaken: false }, { step: 'end-sessions', at: 100, overtaken: false }]);
    const half = settled(owed, 'disable', 100, 'a7');
    expect(stepsOwed(half)).toEqual([{ step: 'end-sessions', at: 100, overtaken: false }]);
    expect(half.account).toBe('a7');
    const done = settled(half, 'end-sessions', 100);
    expect(leftToDo(done)).toBe(false);
    expect(leftToDo(owing(done, ['disable', 'end-sessions'], 100))).toBe(false);
    expect(stepsOwed(owing(done, ['end-sessions'], 101))).toEqual([{ step: 'end-sessions', at: 101, overtaken: false }]);
  });

  it('still includes what a later revocation asked for while an earlier one was being carried out', () => {
    const later = owing(owing(fresh(), ['end-sessions'], 100), ['end-sessions'], 200);
    expect(stepsOwed(settled(later, 'end-sessions', 100))).toEqual([{ step: 'end-sessions', at: 200, overtaken: false }]);
  });

  it('is no longer to disable someone who was let back in since they were removed, though their older sessions still end and they are then let in again', () => {
    const back = admitting(owing(fresh(), ['disable', 'end-sessions'], 100), 'user', 150);
    expect(stepsOwed(back)).toEqual([{ step: 'disable', at: 100, overtaken: true }, { step: 'end-sessions', at: 100, overtaken: false }]);
    const admittedOnce = admitted(back, 150);
    expect(admittedOnce.admitting).toBeUndefined();
    expect(settled(admittedOnce, 'end-sessions', 100).admitting).toBe(true);
  });

  it('never lets someone back in on what they were allowed before they were removed', () => {
    const removed = settled(owing(fresh(), ['disable'], 100), 'disable', 100);
    expect(admitting(removed, 'user', 100)).toBe(removed);
    expect(admitting(owing(fresh(), ['disable'], 100), 'user', 99).admission).toBeUndefined();
    expect(owing(admitting(fresh(), 'user', 90), ['disable'], 100).admission).toBeUndefined();
  });

  it('is nothing once their account was removed for good, whatever is heard of them after, and their emails go with it', () => {
    const gone = settled(owing(withEmails(fresh(), ['cy@example.com']), ['remove-for-good'], 100), 'remove-for-good', 100);
    expect(gone).toMatchObject({ emails: [] });
    expect(gone.account).toBeUndefined();
    expect(owing(gone, ['disable', 'end-sessions'], 200)).toBe(gone);
    expect(admitting(gone, 'user', 300)).toBe(gone);
  });

  it('keeps why it failed until something new is asked or the app is set up again, and one that cannot be done stays left without being tried again', () => {
    const stuck = failing(owing(fresh(), ['disable'], 100), { said: 'cy\'s account could not be disabled', why: 'no key', stuck: true, at: 'x' });
    expect(leftToDo(stuck)).toBe(false);
    expect(leftToDo(failing(stuck, { said: 's', why: 'its machine is off', at: 'x' }))).toBe(true);
    expect(leftToDo(freed(stuck))).toBe(true);
    expect(owing(stuck, ['end-sessions'], 200).failed).toBeUndefined();
    expect(settled(stuck, 'disable', 100).failed).toBeUndefined();
  });

  it('holds the account Koala made and its password together, a new one in place of the old, and no password once their sessions there ended', () => {
    const made = holding(fresh(), { account: 'a7', password: 'sealed-1' });
    expect(made).toMatchObject({ account: 'a7', password: 'sealed-1' });
    expect(holding(made, { password: 'sealed-2' })).toEqual({ ...fresh(), password: 'sealed-2' });
    const ended = settled(owing(made, ['end-sessions'], 100), 'end-sessions', 100);
    expect(ended.account).toBe('a7');
    expect(ended).not.toHaveProperty('password');
    const gone = settled(owing(made, ['remove-for-good'], 100), 'remove-for-good', 100);
    expect(gone).not.toHaveProperty('account');
    expect(gone).not.toHaveProperty('password');
  });

  it('knows a person by every email they had, the latest first, each once', () => {
    const known = withEmails(withEmails(fresh(), ['old@example.com']), ['new@example.com', 'old@example.com']);
    expect(known.emails).toEqual(['new@example.com', 'old@example.com']);
    expect(withEmails(known, ['new@example.com'])).toBe(known);
  });
});
