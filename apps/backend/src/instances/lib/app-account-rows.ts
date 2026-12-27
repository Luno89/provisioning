import type { AppApiWork } from './app-accounts.js';

type Moments = Partial<Record<AppApiWork, number>>;

export interface AppAccountFailure {
  said: string;
  why: string;
  stuck?: true | undefined;
  at: string;
}

export interface AppAccountRow {
  id: string;
  deploymentId: string;
  personId: string;
  ownerId?: string | undefined;
  version: number;
  emails: string[];
  account?: string | undefined;
  password?: string | undefined;
  owed: Moments;
  done: Moments;
  admission?: { as: string; claimsAt: number } | undefined;
  admitting?: true | undefined;
  failed?: AppAccountFailure | undefined;
}

export interface StepOwed {
  step: AppApiWork;
  at: number;
  overtaken: boolean;
}

const IN_ORDER: readonly AppApiWork[] = ['remove-for-good', 'disable', 'end-sessions'];
const CLOSES: readonly AppApiWork[] = ['remove-for-good', 'disable'];

export const accountRow = (app: { id: string; ownerId?: string | undefined }, personId: string): AppAccountRow => ({
  id: `${app.id}:${personId}`, deploymentId: app.id, personId, ...(app.ownerId ? { ownerId: app.ownerId } : {}), version: 0, emails: [], owed: {}, done: {},
});

const goneForGood = (row: AppAccountRow): boolean => row.done['remove-for-good'] !== undefined;

const closedAt = (row: AppAccountRow): number => Math.max(...CLOSES.flatMap((step) => [row.owed[step] ?? -Infinity, row.done[step] ?? -Infinity]));

const less = (row: AppAccountRow, ...fields: ('account' | 'password' | 'admission' | 'admitting' | 'failed')[]): AppAccountRow => {
  const kept = { ...row };
  for (const field of fields) delete kept[field];
  return kept;
};

export function withEmails(row: AppAccountRow, emails: readonly string[]): AppAccountRow {
  if (goneForGood(row)) return row;
  const all = [...new Set([...emails, ...row.emails])];
  return all.join('\n') === row.emails.join('\n') ? row : { ...row, emails: all };
}

export function owing(row: AppAccountRow, steps: readonly AppApiWork[], at: number): AppAccountRow {
  const asked = steps.filter((step) => (row.done[step] ?? -Infinity) < at && (row.owed[step] ?? -Infinity) < at);
  if (goneForGood(row) || asked.length === 0) return row;
  const next = less({ ...row, owed: { ...row.owed, ...Object.fromEntries(asked.map((step) => [step, at])) } }, 'failed');
  if (next.admission === undefined || next.admission.claimsAt > at) return next;
  return less(next, 'admission', 'admitting');
}

export function admitting(row: AppAccountRow, as: string, claimsAt: number, throughApi = true): AppAccountRow {
  if (goneForGood(row) || claimsAt <= closedAt(row)) return row;
  return less({ ...row, admission: { as, claimsAt }, ...(throughApi ? { admitting: true as const } : {}) }, 'failed');
}

export const stepsOwed = (row: AppAccountRow): StepOwed[] =>
  IN_ORDER.flatMap((step) => {
    const at = row.owed[step];
    return at === undefined ? [] : [{ step, at, overtaken: step === 'disable' && row.admission !== undefined && row.admission.claimsAt > at }];
  });

export function settled(row: AppAccountRow, step: AppApiWork, at: number, account?: string): AppAccountRow {
  const { [step]: owedAt, ...others } = row.owed;
  const next = less({
    ...row,
    ...(account ? { account } : {}),
    owed: owedAt !== undefined && owedAt > at ? row.owed : others,
    done: { ...row.done, [step]: Math.max(at, row.done[step] ?? at) },
  }, 'failed', 'password');
  if (step === 'remove-for-good') return less({ ...next, emails: [], owed: {} }, 'account', 'admission', 'admitting');
  return step === 'end-sessions' && next.admission?.as ? { ...next, admitting: true } : next;
}

export const holding = (row: AppAccountRow, held: Pick<AppAccountRow, 'account' | 'password'>): AppAccountRow =>
  ({ ...less(row, 'account', 'password'), ...(held.account ? { account: held.account } : {}), ...(held.password ? { password: held.password } : {}) });

export function admitted(row: AppAccountRow, claimsAt: number, account?: string): AppAccountRow {
  const next = less({ ...row, ...(account ? { account } : {}) }, 'failed');
  return row.admission?.claimsAt === claimsAt ? less(next, 'admitting') : next;
}

export const failing = (row: AppAccountRow, failed: AppAccountFailure): AppAccountRow => ({ ...row, failed });

export const freed = (row: AppAccountRow): AppAccountRow => (row.failed ? less(row, 'failed') : row);

const owes = (row: AppAccountRow): boolean => row.admitting === true || Object.keys(row.owed).length > 0;

export const leftToDo = (row: AppAccountRow): boolean => owes(row) && !row.failed?.stuck;

export const newlyAsked = (row: AppAccountRow): boolean => owes(row) && !row.failed;
