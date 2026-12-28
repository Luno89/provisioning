import { randomBytes } from 'node:crypto';
import { escaped } from '../../platform/lib/sign-in-pages.js';
import { safeAppPath } from './edge-auth.js';

export interface AppSession {
  set: Record<string, string>;
  clear: readonly string[];
}

export interface AppPage {
  html: string;
  headers: Record<string, string>;
}

const HANDING_ON = `
const { app, set, clear, next } = JSON.parse(document.getElementById('session').textContent);
try {
  for (const key of [...clear, ...Object.keys(set)]) localStorage.removeItem(key);
  for (const key of Object.keys(set)) localStorage.setItem(key, set[key]);
  location.replace(next);
} catch (err) {
  document.getElementById('said').textContent = 'Koala could not sign you in to ' + app + ': this browser does not let it keep your sign-in (' + err.message + '). Allow this address to store data, then open it again.';
}
`;

const inScript = (value: unknown): string => JSON.stringify(value).replace(/[<\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

const page = (title: string, body: string, scripts: string[]): AppPage => ({
  html: `<!doctype html><meta charset="utf-8"><title>${escaped(title)}</title><body style="font-family:system-ui;padding:2rem">${body}</body>`,
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': ["default-src 'none'", ...scripts, "style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; '),
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  },
});

export function appSessionPage(app: string, session: AppSession, next: string): AppPage {
  const nonce = randomBytes(18).toString('base64');
  const held = inScript({ app, ...session, next: safeAppPath(next) });
  return page(
    `Opening ${app}`,
    `<p id="said">Signing you in to ${escaped(app)}.</p><script type="application/json" id="session">${held}</script><script nonce="${nonce}">${HANDING_ON}</script>`,
    [`script-src 'nonce-${nonce}'`],
  );
}

export const appKeepsLoginPage = (app: string): AppPage =>
  page(app, `<p>Koala does not sign people in to ${escaped(app)}: it had accounts of its own, so it keeps them and its own login.</p><p><a href="/">Open ${escaped(app)}</a></p>`, []);

export const appSessionRefusedPage = (app: string, why: string, again: string): AppPage =>
  page(`Koala could not sign you in to ${app}`, `<p>Koala could not sign you in to ${escaped(app)}: ${escaped(why)}</p><p><a href="${escaped(again)}">Try again</a></p>`, []);
