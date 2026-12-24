import { createServer, type Server } from 'node:http';
import { spawn } from 'node:child_process';
import { CliClient, type CliTokens } from '@koala/engine-core/cli-client';
import { ignore } from '@koala/engine-core/failures';

// A person signs the CLI in. With a browser on the machine, the CLI listens on a
// loopback port, opens root's sign-in page, and catches the redirect carrying the
// code (RFC 8252). On a machine with no browser, the CLI asks root for a user code
// (RFC 8628), shows it, and polls until the person confirms it on another screen.
// The tokens land in the caller's hands; saving them is the caller's job.

export interface LoginOptions {
  rootUrl: string;
  /** Sign in with a user code (no browser) instead of a loopback redirect. */
  device?: boolean | undefined;
  /** Open the sign-in url. Injected for tests; the default opens the person's browser. */
  openBrowser?: ((url: string) => Promise<void>) | undefined;
  /** Where the CLI tells the person what to do. Defaults to stdout. */
  write?: ((line: string) => void) | undefined;
  /** How long to wait for the sign-in to come back, in milliseconds. */
  deadlineMs?: number | undefined;
}

const DEFAULT_DEADLINE_MS = 5 * 60 * 1000;

export const openInBrowser = async (url: string): Promise<void> => {
  const [cmd, args] = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', (err) => {
    ignore('the browser opener failed; the url is printed so the person can open it by hand')(err);
  });
  child.unref();
};

export async function login(options: LoginOptions): Promise<CliTokens> {
  const client = new CliClient({ rootUrl: options.rootUrl });
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  if (options.device) {
    const device = await client.startDevice();
    const page = device.verificationUriComplete ?? device.verificationUri;
    write(`To sign in, open ${page} and enter the code ${device.userCode}.`);
    write('Waiting for you to confirm the code...');
    const deadlineMs = options.deadlineMs ?? device.expiresIn * 1000;
    return client.pollDevice(device.deviceCode, { deadlineMs, intervalMs: device.interval * 1000 });
  }
  return loginThroughLoopback(client, options);
}

async function loginThroughLoopback(client: CliClient, options: LoginOptions): Promise<CliTokens> {
  const server: Server = createServer();
  const { port } = await new Promise<{ port: number }>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (typeof addr === 'object' && addr) resolve({ port: addr.port });
      else reject(new Error('the loopback sign-in has no port to listen on'));
    });
  });
  const redirectUri = `http://127.0.0.1:${port}`;
  const session = await client.startLoopback(redirectUri);
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const code = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the sign-in timed out before the browser came back; run the login again')), deadlineMs);
    timer.unref();
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', redirectUri);
      const answer = (status: number, body: string): void => {
        res.writeHead(status, { 'content-type': 'text/plain' });
        res.end(body);
      };
      if (url.searchParams.get('state') !== session.state) {
        answer(400, 'That sign-in did not come back to this terminal. Run the login again.');
        clearTimeout(timer);
        reject(new Error('the sign-in came back with the wrong state; run it again'));
        return;
      }
      const received = url.searchParams.get('code');
      if (!received) {
        answer(400, 'The sign-in did not carry a code. Run the login again.');
        clearTimeout(timer);
        reject(new Error('the sign-in carried no code; run it again'));
        return;
      }
      answer(200, 'You are signed in. You can close this tab and return to your terminal.');
      clearTimeout(timer);
      resolve(received);
    });
  });
  try {
    write('Opening your browser to sign in...');
    write(`If it did not open, visit: ${session.authorizeUrl}`);
    const open: (url: string) => Promise<void> = options.openBrowser ?? openInBrowser;
    await open(session.authorizeUrl);
    const received = await code;
    return await client.exchangeCode(received, session);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}
