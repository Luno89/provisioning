import { until, waiting } from './until.js';
import { browsing } from './browsing.js';

export interface SignUpAccount {
  email: string;
  password: string;
  inviteCode: string;
}

export interface SignedUp {
  status: number;
  error?: string;
  cookies: string[];
  user?: { id: string; email: string };
}

const errorOf = (body: unknown): string | undefined =>
  body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : undefined;

async function asJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

export type StackUnderTest = { production: true; mailpitApi: string } | { production: false };

export function codeHandedOut(stack: StackUnderTest, devCode: unknown, what: string): string | undefined {
  if (stack.production && devCode !== undefined) throw new Error(`a production backend handed back ${what} (devCode) instead of only emailing it`);
  return typeof devCode === 'string' ? devCode : undefined;
}

export async function codeFromMailpit(mailpitApi: string, email: string, after: number, subject = 'Your Koala sign-up code'): Promise<string> {
  return until(`the email "${subject}" to ${email}`, async () => {
    const listed = await (await fetch(`${mailpitApi}/api/v1/messages`)).json() as { messages: Array<{ ID: string; Created: string; Subject: string; To: Array<{ Address: string }> }> };
    const sent = listed.messages.find((message) => message.Subject === subject
      && Date.parse(message.Created) >= after - 1000
      && message.To.some((to) => to.Address.toLowerCase() === email.toLowerCase()));
    if (!sent) return waiting(`${listed.messages.length} messages in the mailbox, none with that subject to that address`);
    const message = await (await fetch(`${mailpitApi}/api/v1/message/${sent.ID}`)).json() as { Text: string };
    return /\b(\d{6})\b/.exec(message.Text)?.[1] ?? waiting('the email holds no six-digit code');
  }, async () => ((await fetch(`${mailpitApi}/api/v1/messages`).then(() => true, () => false)) ? undefined : `the test mailbox at ${mailpitApi} is not answering`));
}

export async function signUp(apiBase: string, account: SignUpAccount, stack: StackUnderTest, options: { headers?: Record<string, string>; send?: typeof fetch } = {}): Promise<SignedUp> {
  const send = options.send ?? fetch;
  const post = (path: string, body: unknown) => send(`${apiBase}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
    body: JSON.stringify(body),
  });
  const browser = browsing(apiBase.replace(/\/api$/, ''), { headers: options.headers ?? {}, send });
  const resume = await browser.resume();
  const asked = Date.now();
  const registered = await post('/auth/register', account);
  const pending = await asJson(registered) as { verify?: string; devCode?: string };
  if (registered.status !== 200) return { status: registered.status, ...(errorOf(pending) ? { error: errorOf(pending)! } : {}), cookies: [] };
  if (!pending.verify) return { status: registered.status, cookies: registered.headers.getSetCookie().map((line) => line.split(';')[0]!) };
  let code = codeHandedOut(stack, pending.devCode, `${account.email}'s sign-up code`);
  if (!code) {
    if (!stack.production) throw new Error(`${account.email}'s sign-up code was emailed, and this suite reads no mailbox`);
    code = await codeFromMailpit(stack.mailpitApi, account.email, asked);
  }
  const verified = await browser.hop(`${resume}/sign-up/verify`, { id: pending.verify, code });
  const body = await asJson(verified) as { next?: string };
  if (verified.status !== 200 || !body.next) return { status: verified.status, ...(errorOf(body) ? { error: errorOf(body)! } : {}), cookies: browser.cookies() };
  await browser.followed(body.next, (at) => at.hash.startsWith('#'));
  const me = await browser.hop('/api/auth/me');
  const user = await asJson(me) as { id?: string; email?: string };
  return {
    status: me.status,
    ...(errorOf(user) ? { error: errorOf(user)! } : {}),
    cookies: browser.cookies(),
    ...(user.id && user.email ? { user: { id: user.id, email: user.email } } : {}),
  };
}

export const sessionCookieOf = (signedUp: SignedUp): string | undefined =>
  signedUp.cookies.find((pair) => /^(__Host-)?koala_sid=/.test(pair));
