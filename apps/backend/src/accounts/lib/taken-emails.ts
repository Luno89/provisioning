export const ACCOUNTS_WITHOUT_EMAIL = 'accounts-without-an-email';

export function accountsLeftWithoutEmail(users: ReadonlyArray<{ email: string }>): string | undefined {
  const without = users.filter((user) => user.email === '').length;
  if (without < 2) return undefined;
  return `${without} accounts have no current email, since someone else took the address each of them had. A release from before that could happen keeps one account per email, the empty one included, so it cannot start on these`;
}
