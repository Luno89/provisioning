import { ignore } from '@koala/engine-core/failures';
import { loadCliConfig } from './cli-config.js';

// Who is signed in, and which Koala the CLI is pointed at. The identity comes from
// the id token the sign-in returned (its claims: sub and email).

export interface Whoami {
  rootUrl: string;
  email?: string | undefined;
  sub?: string | undefined;
  koala?: string | undefined;
}

const idTokenClaims = (idToken: string): Record<string, unknown> => {
  const payload = idToken.split('.')[1];
  if (!payload) return {};
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch (err) {
    ignore('an id token that will not decode still names a sign-in; whoami shows the root and the Koala')(err);
    return {} as Record<string, unknown>;
  }
};

export async function whoami(env: NodeJS.ProcessEnv = process.env): Promise<Whoami> {
  const config = await loadCliConfig(env);
  if (!config) throw new Error('you are not signed in; run koala login');
  const claims = idTokenClaims(config.idToken);
  const email = typeof claims.email === 'string' ? claims.email : undefined;
  const sub = typeof claims.sub === 'string' ? claims.sub : undefined;
  return { rootUrl: config.rootUrl, ...(email ? { email } : {}), ...(sub ? { sub } : {}), ...(config.koala ? { koala: config.koala } : {}) };
}
