import { describe, expect, it } from 'vitest';
import { deviceCodePage, deviceConfirmPage, deviceDonePage, programApprovalPage } from './device-pages.js';

const FORM = '<form id="op.deviceInputForm" method="post" action="/oidc/device"><input type="text" name="user_code" placeholder="Enter code" onfocus="this.select(); this.onfocus = undefined;" autofocus></input></form>';
const CONFIRM = '<form id="op.deviceConfirmForm" method="post" action="/oidc/device"><input type="hidden" name="confirm" value="yes"/></form>';

describe('root\'s pages for signing a terminal in with a code', () => {
  it('asks for the code, with no script of its own a content policy would stop', () => {
    const { status, html } = deviceCodePage(FORM, undefined);
    expect(status).toBe(200);
    expect(html).toContain('name="user_code"');
    expect(html).toContain('form="op.deviceInputForm"');
    expect(html).not.toContain('onfocus');
  });

  it.each([
    ['NotFoundError', 400, /no sign-in is waiting for that code/i],
    ['NoCodeError', 400, /enter the code/i],
    ['ExpiredError', 400, /ran out/i],
    ['AlreadyUsedError', 400, /used already/i],
    ['Error', undefined, /could not be finished/i],
  ])('says what was wrong when the code did not work (%s)', (name, status, words) => {
    const page = deviceCodePage(FORM, { name });
    expect(page.status).toBe(status);
    expect(page.html).toMatch(words);
    expect(page.html).toContain('name="user_code"');
  });

  it('says a refusal was a refusal and asks for nothing more', () => {
    const page = deviceCodePage(FORM, { name: 'AbortedError' });
    expect(page.status).toBe(200);
    expect(page.html).toMatch(/you refused/i);
    expect(page.html).not.toContain('<form');
  });

  it('says what asks to be signed in, what it would be able to do, its code and where it asked from, and offers to refuse', () => {
    const html = deviceConfirmPage(CONFIRM, { asking: 'The Koala CLI', code: 'ABCD-EFGH', from: '203.0.113.9' });
    for (const said of ['The Koala CLI', 'ABCD-EFGH', '203.0.113.9', 'as you']) expect(html).toContain(said);
    expect(html).toMatch(/<button[^>]*form="op.deviceConfirmForm"[^>]*name="abort" value="yes"/);
  });

  it('shows what a stranger could have chosen as text, never as markup', () => {
    const html = deviceConfirmPage(CONFIRM, { asking: '<b>x</b>', code: '"><script>', from: '<i>' });
    expect(html).not.toMatch(/<b>x|<script>|<i>/);
  });

  it('says it cannot tell where the request came from when root was not told', () => {
    expect(deviceConfirmPage(CONFIRM, { asking: 'The Koala CLI', code: 'A', from: undefined })).toMatch(/could not tell where/i);
  });

  it('says who is signed in now and that the page is done with', () => {
    expect(deviceDonePage('The Koala CLI')).toMatch(/The Koala CLI is signed in/);
  });
});

describe('root\'s page for a program on the person\'s own computer', () => {
  it('says which program asks, as whom and what it would reach, and offers to allow or refuse it', () => {
    const html = programApprovalPage({ asking: 'The Koala CLI', email: 'ada@example.com', action: '/oidc/interaction/x/approval' });
    for (const named of ['The Koala CLI', 'ada@example.com', 'your projects and your machines', 'koala login']) expect(html).toContain(named);
    expect(html).toContain('action="/oidc/interaction/x/approval"');
    expect(html).toMatch(/<button[^>]*name="answer" value="allow"/);
    expect(html).toMatch(/<button[^>]*name="answer" value="refuse"/);
    expect(html).not.toMatch(/<script|\son[a-z]+=/);
  });

  it('shows an email as text, never as markup', () => {
    expect(programApprovalPage({ asking: 'x', email: '"<b>a</b>"@example.com', action: '/x' })).not.toContain('<b>a');
  });
});
