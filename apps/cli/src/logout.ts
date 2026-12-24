import { CliClient } from '@koala/engine-core/cli-client';
import { ignore } from '@koala/engine-core/failures';
import { clearCliConfig, loadCliConfig } from './cli-config.js';

// Logging out hands the refresh token back to root - ending the grant, so the tokens
// stop working now, not at their expiry - and forgets the local settings.

export async function logout(env: NodeJS.ProcessEnv = process.env): Promise<{ revoked: boolean }> {
  const config = await loadCliConfig(env);
  if (!config) return { revoked: false };
  const client = new CliClient({ rootUrl: config.rootUrl });
  let revoked = false;
  try {
    await client.revoke(config.refreshToken, 'refresh_token');
    revoked = true;
  } catch (err) {
    ignore('root may already have ended this sign-in, or be unreachable; the local tokens are cleared either way, which is the point of logging out')(err);
  }
  await clearCliConfig(env);
  return { revoked };
}
