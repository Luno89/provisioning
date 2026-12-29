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
  await deps.store.saveUser(readied.user);
  if (user.email !== email) await deps.security.record({ ownerId: userId, kind: 'email-changed', by: 'operator', emails: { was: user.email, now: email } });
  for (const link of user.signInLinks ?? []) await deps.security.record({ ownerId: userId, kind: 'provider-unlinked', by: 'operator', provider: new URL(link.issuer).hostname });
  return email;
}
