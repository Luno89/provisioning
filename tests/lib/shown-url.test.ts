import { describe, expect, it } from 'vitest';
import { shownUrl, urlsHidden } from './shown-url.js';

const MADE_UP = 'made-up-value-0123456789';

describe('an address the test tooling prints or keeps', () => {
  it('hides what signs someone in or out, and keeps where the page is', () => {
    expect(shownUrl(`http://root.test/oidc/session/end?id_token_hint=${MADE_UP}&client_id=koala`)).toBe('http://root.test/oidc/session/end?id_token_hint=<hidden>&client_id=koala');
    expect(shownUrl(`http://dev.test/auth/login?code=${MADE_UP}&state=${MADE_UP}&iss=http%3A%2F%2Froot.test`)).toBe('http://dev.test/auth/login?code=<hidden>&state=<hidden>&iss=http%3A%2F%2Froot.test');
    expect(shownUrl(`http://root.test/#/join?code=${MADE_UP}`)).toBe('http://root.test/#/join?code=<hidden>');
    expect(shownUrl(`http://app.test/#access_token=${MADE_UP}&token_type=bearer`)).toBe('http://app.test/#access_token=<hidden>&token_type=<hidden>');
    expect(shownUrl(`https://api.test/v1?token=${MADE_UP}&refresh_token=${MADE_UP}&client_secret=${MADE_UP}&password=${MADE_UP}&api_key=${MADE_UP}`)).not.toContain(MADE_UP);
  });

  it('hides a name and password written before the host', () => {
    expect(shownUrl(`https://owner:${MADE_UP}@git.test/koala/research.git`)).toBe('https://<hidden>@git.test/koala/research.git');
    expect(shownUrl(`https://${MADE_UP}@git.test/koala/research.git`)).toBe('https://<hidden>@git.test/koala/research.git');
  });

  it('hides them inside an address carried by another, and the sign-in it resumes', () => {
    const inner = encodeURIComponent(`/oidc/auth?code=${MADE_UP}&state=${MADE_UP}`);
    expect(shownUrl(`http://root.test/?next=${inner}`)).not.toContain(MADE_UP);
    expect(shownUrl(`http://root.test/?resume=%2Foidc%2Finteraction%2F${MADE_UP}`)).toBe('http://root.test/?resume=%2Foidc%2Finteraction%2F<hidden>');
    expect(shownUrl(`http://root.test/oidc/interaction/${MADE_UP}/login`)).toBe('http://root.test/oidc/interaction/<hidden>/login');
  });

  it('leaves an address with nothing to hide as it is', () => {
    for (const plain of ['http://dev.test:5173/#/settings', 'http://music.test:8000/app/#/album/recentlyAdded?sort=recently_added&order=DESC&filter={}', 'http://root.test/auth/onboarding?step=2', 'http://dev.test/#/projects-on?refused=1', 'mailto:someone@example.com']) {
      expect(shownUrl(plain)).toBe(plain);
    }
  });

  it('hides them wherever they stand in a line of a log, a signed token on its own included', () => {
    const signed = [Buffer.from('{"alg":"none"}'), Buffer.from('{"sub":"made-up"}'), Buffer.from('signature')].map((part) => part.toString('base64url')).join('.');
    const line = `    still waiting for root (not shown; the page is at http://root.test/oidc/session/end?id_token_hint=${MADE_UP}); console: GET http://dev.test/auth/login?code=${MADE_UP} 401, bearer ${signed}`;
    expect(urlsHidden(line)).toBe('    still waiting for root (not shown; the page is at http://root.test/oidc/session/end?id_token_hint=<hidden>); console: GET http://dev.test/auth/login?code=<hidden> 401, bearer <hidden>');
    expect(urlsHidden('someone@example.com invited; 2 passed, 0 failed')).toBe('someone@example.com invited; 2 passed, 0 failed');
  });
});
