import { configFromTokens, loadCliConfig, saveCliConfig } from './cli-config.js';
import { login } from './login.js';
import { logout } from './logout.js';
import { whoami } from './whoami.js';

const USAGE = `koala - a person's terminal client for their Koala

usage: koala <command> [flags]

commands:
  login          sign in to root (--root=<url> the first time; --device for a code on a headless box)
  logout         end the sign-in and forget the tokens
  whoami         who is signed in, and which Koala the CLI is pointed at`;

const flag = (rest: string[], name: string): string | undefined => {
  const prefix = `${name}=`;
  const arg = rest.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : undefined;
};

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case 'login': {
      const saved = await loadCliConfig();
      const rootUrl = flag(rest, '--root') ?? saved?.rootUrl;
      if (!rootUrl) throw new Error('koala needs a root to sign into: koala login --root=https://your-root');
      const tokens = await login({ rootUrl, device: rest.includes('--device') });
      await saveCliConfig(configFromTokens(rootUrl, tokens, saved?.koala));
      console.log('Signed in.');
      return;
    }
    case 'logout': {
      const { revoked } = await logout();
      console.log(revoked ? 'Signed out.' : 'There was nothing signed in to forget.');
      return;
    }
    case 'whoami': {
      const me = await whoami();
      console.log(me.email ?? me.sub ?? 'a person');
      if (me.koala) console.log(`pointed at ${me.koala}`);
      console.log(`root: ${me.rootUrl}`);
      return;
    }
    default:
      console.log(USAGE);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
