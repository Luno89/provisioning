import { emailProblem, normalEmail } from '../lib/sign-up.js';
import { readiedForProviderLink } from '../lib/provider-sign-in.js';
import type { AccountsStore } from '../store.js';
import type { SecurityRecorder } from './SecurityEvents.js';

export async function prepareProviderLink(deps: {
  store: Pick<AccountsStore, 'getUserById' | 'getUserByEmail' | 'saveUser'>;
  security: SecurityRecorder;
}, userId: string, given: string): Promise<string> {
  const email = normalEmail(given);
  const malformed = emailProblem(email);
  if (malformed) throw new Error(`${given}: ${malformed}`);
  const user = await deps.store.getUserById(userId);
  if (!user) throw new Error(`there is no account ${userId} in this database`);
  const readied = readiedForProviderLink(user, email, await deps.store.getUserByEmail(email));
  if (!readied.ok) throw new Error(readied.why);
  await deps.security.record([
    ...(user.email === email ? [] : [{ ownerId: userId, kind: 'email-changed' as const, by: 'operator' as const, emails: { was: user.email, now: email } }]),
    ...(user.signInLinks ?? []).map((link) => ({ ownerId: userId, kind: 'provider-unlinked' as const, by: 'operator' as const, provider: new URL(link.issuer).hostname })),
  ], (tx) => deps.store.saveUser(readied.user, tx));
  return email;
}
