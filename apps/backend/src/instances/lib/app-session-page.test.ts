import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { appKeepsLoginPage, appSessionPage, appSessionRefusedPage } from './app-session-page.js';

const SESSION = { set: { token: 't-1', name: '</script><img src=x onerror=alert(1)>\u2028&"' }, clear: ['avatar'] };

function opened(html: string, stored: Record<string, string> = {}, storing: () => void = () => undefined) {
  const block = (pattern: RegExp): string => pattern.exec(html)?.[1] ?? '';
  const said = { textContent: '' };
  const kept = new Map(Object.entries(stored));
  const went: string[] = [];
  runInNewContext(block(/<script nonce="[^"]+">([\s\S]*?)<\/script>/), {
    document: { getElementById: (id: string) => (id === 'session' ? { textContent: block(/<script type="application\/json" id="session">([\s\S]*?)<\/script>/) } : said) },
    localStorage: { setItem: (key: string, value: string) => { storing(); kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } },
    location: { replace: (to: string) => { went.push(to); } },
  });
  return { stored: Object.fromEntries(kept), went, said: said.textContent };
}

describe('the page that hands an app\'s session to the browser', () => {
  it('leaves the session where the app looks for it, drops what an earlier person left there, and goes to the app', () => {
    const { html } = appSessionPage('Music', SESSION, '/app/?a=1&b=2');
    expect(opened(html, { token: 'earlier', avatar: 'earlier', theme: 'dark' })).toEqual({ stored: { ...SESSION.set, theme: 'dark' }, went: ['/app/?a=1&b=2'], said: '' });
  });

  it('says so and stays when the browser keeps nothing for the app', () => {
    const { html } = appSessionPage('Music', SESSION, '/');
    const tried = opened(html, {}, () => { throw new Error('storage is blocked'); });
    expect(tried).toEqual({ stored: {}, went: [], said: 'Koala could not sign you in to Music: this browser does not let it keep your sign-in (storage is blocked). Allow this address to store data, then open it again.' });
  });

  it('leaves nothing of an earlier person\'s session there when the browser keeps none of the new one', () => {
    const { html } = appSessionPage('Music', SESSION, '/');
    const tried = opened(html, { token: 'earlier', name: 'earlier', avatar: 'earlier', theme: 'dark' }, () => { throw new Error('it is full'); });
    expect(tried.stored).toEqual({ theme: 'dark' });
    expect(tried.went).toEqual([]);
  });

  it('never leaves the app\'s own address', () => {
    for (const elsewhere of ['//evil.example', 'https://evil.example', 'javascript:alert(1)', '/\\evil.example']) {
      expect(opened(appSessionPage('Music', SESSION, elsewhere).html).went).toEqual(['/']);
    }
  });

  it('runs only its own script, is kept by no cache and shown in no frame, with a new nonce each time', () => {
    const pages = [appSessionPage('Music', SESSION, '/'), appSessionPage('Music', SESSION, '/')];
    const nonces = pages.map(({ html }) => /<script nonce="([^"]+)">/.exec(html)![1]!);
    expect(new Set(nonces).size).toBe(2);
    expect(pages[0]!.headers).toEqual({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonces[0]}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  it('shows the app\'s name as text, whatever it holds', () => {
    const { html } = appSessionPage('<b>Mu"sic</b>', SESSION, '/');
    expect(html).not.toContain('<b>');
    expect(opened(html, {}, () => { throw new Error('blocked'); }).said).toContain('<b>Mu"sic</b>');
  });
});

describe('the page shown when Koala could not sign someone in to an app', () => {
  it('says why, and offers to try again where they were going', () => {
    const { html, headers } = appSessionRefusedPage('Music', 'Navidrome refused <that>', '/.koala/again?path=/app/&x=1');
    expect(html).toContain('Koala could not sign you in to Music: Navidrome refused &#60;that&#62;');
    expect(html).toContain('<a href="/.koala/again?path=/app/&#38;x=1">Try again</a>');
    expect(headers['Content-Security-Policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    expect(headers['Cache-Control']).toBe('no-store');
  });

  it('says an app keeps its own login, and offers the app itself', () => {
    const { html } = appKeepsLoginPage('Mu<sic');
    expect(html).toContain('Koala does not sign people in to Mu&#60;sic: it had accounts of its own, so it keeps them and its own login.');
    expect(html).toContain('<a href="/">Open Mu&#60;sic</a>');
  });
});
