import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { chromium, type Browser } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { EVIDENCE_VARIABLE } from './failure-evidence.js';
import { freshPlaces } from './fresh-places.js';
import { koalasPage, script } from './koalas-page.js';
import { onLoopback } from './loopback.js';
import { until, waiting } from './until.js';
import { visiting } from './visited-page.js';
import { drawn, filled, pressed, reached, returning, seen, watched, whatPageLeft, type Ended, type Watched } from './watched-page.js';

const aPlace = freshPlaces('watched-page-');

const SETTINGS = ['NO WRINKLES', 'Platform Operations', 'Koala', 'Project settings', 'Members', 'Only the owner changes who is on this project'];

function site(): Server {
  return createServer((request, response) => {
    if (request.url === '/api/auth/me') {
      response.statusCode = 401;
      response.end();
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end(`<html><body>${SETTINGS.map((line) => `<p>${line}</p>`).join('')}<script>console.log('settings drawn'); fetch('/api/auth/me');</script></body></html>`);
  });
}

const endsOnSecondLook = (): (() => Promise<string | undefined>) => {
  let asked = 0;
  return async () => {
    asked += 1;
    return asked > 1 ? 'the test has seen what it waited for' : undefined;
  };
};

async function onSettings(browser: Browser, root: string, port: number): Promise<Watched> {
  const watching = await watched(await browser.newContext(), { [EVIDENCE_VARIABLE]: root });
  const signedOut = watching.page.waitForResponse((response) => response.url().endsWith('/api/auth/me'), { timeout: 0 });
  await watching.page.goto(`http://127.0.0.1:${port}/#/projects/project/p1/settings`);
  await signedOut;
  return watching;
}

async function keptFor(watching: Watched, said: string[], what: string, root: string, port: number): Promise<Record<string, unknown>> {
  await Promise.all(watching.pages?.taken ?? []);
  const line = said.find((one) => one.startsWith(`    still waiting for ${what} (`));
  const named = /its page: (\S+\/page\.png), (\S+\/text\.txt), (\S+\/state\.json)$/.exec(line ?? '');
  expect(named, said.join('\n')).not.toBeNull();
  const [, picture, text, state] = named!;
  expect(picture!.startsWith(root)).toBe(true);
  const kept = JSON.parse(readFileSync(state!, 'utf8')) as Record<string, unknown>;
  expect(kept).toMatchObject({ url: `http://127.0.0.1:${port}/#/projects/project/p1/settings`, readyState: 'complete', waitingFor: what, picture });
  expect(readFileSync(picture!).subarray(1, 4).toString()).toBe('PNG');
  expect(readFileSync(text!, 'utf8').split('\n').filter(Boolean)).toEqual(SETTINGS);
  return kept;
}

describe('a wait on what a browser shows keeps the page each time why it waits changes', () => {
  const said: string[] = [];

  async function opened(): Promise<{ root: string; port: number; server: Server; browser: Browser }> {
    said.splice(0);
    vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); });
    const server = site();
    const port = await onLoopback(server);
    return { root: aPlace(), port, server, browser: await chromium.launch() };
  }

  async function closed(server: Server, browser: Browser): Promise<void> {
    vi.restoreAllMocks();
    await browser.close();
    server.close();
  }

  it('names where it kept the page\'s picture, its whole text and its state, and the files hold them', async () => {
    const { root, port, server, browser } = await opened();
    try {
      const watching = await onSettings(browser, root, port);
      await expect(seen(watching, 'People\'s address box', watching.page.getByLabel('Email address to invite'), endsOnSecondLook()))
        .rejects.toThrow('People\'s address box: the test has seen what it waited for');
      const kept = await keptFor(watching, said, 'People\'s address box', root, port);
      expect(kept.console).toContain('log: settings drawn');
      expect(kept.responses).toContain('401 GET /api/auth/me');
    } finally {
      await closed(server, browser);
    }
  });

  it('keeps and says what a page paused in its debugger shows, without the wait hanging on it', async () => {
    const { root, port, server, browser } = await opened();
    try {
      const watching = await onSettings(browser, root, port);
      const debuggerSession = await watching.page.context().newCDPSession(watching.page);
      let paused = false;
      debuggerSession.on('Debugger.paused', () => { paused = true; });
      await debuggerSession.send('Debugger.enable');
      await watching.page.evaluate('setTimeout(() => { debugger; })');
      await until('the page to pause in its debugger', async () => (paused ? true : waiting('the page runs')));
      await expect(reached(watching, 'the next page', (url) => url.pathname === '/next', endsOnSecondLook()))
        .rejects.toThrow('the next page: the test has seen what it waited for');
      await keptFor(watching, said, 'the next page', root, port);
      expect(said.some((line) => line.includes('says: NO WRINKLES · Platform Operations · Koala'))).toBe(true);
    } finally {
      await closed(server, browser);
    }
  });
});

const PROMPT = '<div role="dialog" aria-label="An open question" style="position:fixed;inset:0;background:rgba(0,0,0,.6)"><p>Answer this first</p></div>';

function people(): Server {
  return createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    const prompt = request.url === '/' ? '' : PROMPT;
    const above = request.url === '/scrolled' ? '<div style="height:3000px"></div><script>addEventListener("load", () => scrollTo(0, document.body.scrollHeight))</script>' : '';
    response.end(`<html><body><form onsubmit="event.preventDefault(); document.body.insertAdjacentHTML('beforeend', '<p>invited</p>')"><label>Email address to invite <input></label><button type="submit">Invite</button></form>${above}${prompt}</body></html>`);
  });
}

describe('pressing what a browser shows', () => {
  const said: string[] = [];

  async function opened(path: string): Promise<{ watching: Watched; server: Server; browser: Browser }> {
    said.splice(0);
    vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); });
    const server = people();
    const port = await onLoopback(server);
    const browser = await chromium.launch();
    const watching = await watched(await browser.newContext(), {});
    await watching.page.goto(`http://127.0.0.1:${port}${path}`);
    return { watching, server, browser };
  }

  async function closed(server: Server, browser: Browser): Promise<void> {
    vi.restoreAllMocks();
    await browser.close();
    server.close();
  }

  it('presses it once it is on the page and nothing covers it', async () => {
    const { watching, server, browser } = await opened('/');
    try {
      await pressed(watching, 'Invite', watching.page.getByRole('button', { name: 'Invite' }));
      await seen(watching, 'the invite made', watching.page.getByText('invited', { exact: true }));
      expect(await watching.page.getByText('invited', { exact: true }).count()).toBe(1);
    } finally {
      await closed(server, browser);
    }
  });

  it('says what covers it while it waits, ends at once when the caller names why, and never presses what lies under', async () => {
    const { watching, server, browser } = await opened('/prompted');
    try {
      const prompt = watching.page.getByRole('dialog');
      let asked = 0;
      const covering = async (): Promise<string | undefined> => {
        asked += 1;
        return asked > 1 && (await prompt.isVisible()) ? `a dialog covers the page: ${await prompt.getAttribute('aria-label')}` : undefined;
      };
      await expect(pressed(watching, 'Invite', watching.page.getByRole('button', { name: 'Invite' }), covering))
        .rejects.toThrow('Invite: a dialog covers the page: An open question');
      expect(said.some((line) => line.startsWith('    still waiting for Invite (covered by dialog "An open question";')), said.join('\n')).toBe(true);
      expect(await watching.page.getByText('invited', { exact: true }).count()).toBe(0);
    } finally {
      await closed(server, browser);
    }
  });

  it('says what covers a button the page has scrolled past, instead of pressing at it without a word', async () => {
    const { watching, server, browser } = await opened('/scrolled');
    try {
      watching.page.context().setDefaultTimeout(2000);
      const invite = watching.page.getByRole('button', { name: 'Invite' });
      await until('the button scrolled past', async () => ((await invite.boundingBox())!.y < 0 ? true : waiting('it is still in view')));
      let asked = 0;
      await expect(pressed(watching, 'Invite', invite, async () => { asked += 1; return asked > 1 ? 'a dialog covers the page' : undefined; })).rejects.toThrow('Invite: a dialog covers the page');
      expect(said.some((line) => line.startsWith('    still waiting for Invite (covered by dialog "An open question";')), said.join('\n')).toBe(true);
    } finally {
      await closed(server, browser);
    }
  });
});

const LATER = '<button type="button" onclick="document.body.insertAdjacentHTML(\'beforeend\', \'<p>gone on</p>\')">Go on</button>';
const drawsLater = `const draw = () => document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(LATER)});`;
const AT_REST = 'the page is at rest without it: nothing it asked for is still on its way, and it reads the same twice running';
const LOOKS = 5;

const onLastLook = (then: () => string | Promise<unknown> | void): Ended => {
  let asked = 0;
  return async () => {
    asked += 1;
    const said = asked === LOOKS ? await then() : undefined;
    return typeof said === 'string' ? said : undefined;
  };
};
const notEnded = (): Ended => onLastLook(() => `not ended after ${LOOKS} looks`);

async function onPage(body: string, look: (watching: Watched, answers: { slowly(): void }) => Promise<void>): Promise<void> {
  const held: ServerResponse[] = [];
  await visiting((request: IncomingMessage, response) => {
    if (request.url?.startsWith('/slow')) { held.push(response); return; }
    if (request.url === '/lost') { request.socket.destroy(); return; }
    response.setHeader('content-type', request.url === '/' ? 'text/html' : 'text/plain');
    response.end(request.url === '/' ? `<html><head><link rel="icon" href="data:,"></head><body><h1>Projects</h1>${body}</body></html>` : 'answered');
  }, (watching) => look(watching, { slowly: () => { for (const response of held.splice(0)) response.end('answered'); } }));
}

const goOn = (watching: Watched) => watching.page.getByRole('button', { name: 'Go on' });
const wentOn = async (watching: Watched) => { expect(await watching.page.getByText('gone on').count()).toBe(1); };

describe('a wait for what the page itself draws, once nothing more is coming', () => {
  it('ends with what the page shows, for a control to press, a box to fill and a heading to read', async () => {
    await onPage('<p>Nothing to do here</p>', async (watching) => {
      const shows = /at rest without it.*not shown; the page is at http:\/\/127\.0\.0\.1:\d+\/ and says: Projects · Nothing to do here/;
      await expect(pressed(watching, 'Go on', goOn(watching), notEnded())).rejects.toThrow(shows);
      await expect(filled(watching, 'the name', watching.page.getByLabel('Name'), 'Shop', notEnded())).rejects.toThrow(shows);
      await expect(drawn(watching, 'the heading', watching.page.getByRole('heading', { name: 'Apps' }), notEnded())).rejects.toThrow(shows);
    });
  });

  it('ends on a page that stays blank, and says it shows no text', async () => {
    await visiting((_request, response) => { response.setHeader('content-type', 'text/html'); response.end('<html><head><link rel="icon" href="data:,"></head><body></body></html>'); }, async (watching) => {
      await expect(filled(watching, 'the sign-in form', watching.page.getByLabel('Email Address'), 'a@koala.test', notEnded())).rejects.toThrow(/at rest without it.*and shows no text/);
    });
  });

  it('ends on a page that lost a script to anything but a network change, which no page asks for again', async () => {
    await visiting((request, response) => {
      if (request.url === '/app.js') { request.socket.destroy(); return; }
      response.setHeader('content-type', 'text/html');
      response.end('<html><head><link rel="icon" href="data:,"></head><body><p>Projects</p><script type="module" src="/app.js"></script></body></html>');
    }, async (watching) => {
      await until('the script lost', async () => (watching.recent!.responses.some((line) => line.startsWith('failed GET /app.js')) ? true : waiting('not yet')));
      await expect(pressed(watching, 'Go on', goOn(watching), notEnded())).rejects.toThrow(/at rest without it.*says: Projects/);
    });
  });

  it('ends any wait, even for what someone else brings, once Koala\'s page says it could not load', async () => {
    let loads = 0;
    await visiting(koalasPage((request) => { loads += 1; request.socket.destroy(); }), async (watching) => {
      await expect(seen(watching, 'the invitation', goOn(watching), notEnded())).rejects.toThrow(/the page could not load, and nothing loads it again.*says: Koala could not load: part of it did not reach this browser/);
      await expect(drawn(watching, 'the projects', goOn(watching), notEnded())).rejects.toThrow(/the page could not load, and nothing loads it again.*says: Koala could not load/);
    });
    expect(loads).toBe(1);
  });

  it('ends when the control stays disabled, or stays under a dialog that only a person can close', async () => {
    await onPage(`<button disabled>Go on</button>`, async (watching) => {
      await expect(pressed(watching, 'Go on', goOn(watching), notEnded())).rejects.toThrow(`${AT_REST} (shown, but disabled`);
    });
    await onPage(`${LATER}${PROMPT}`, async (watching) => {
      await expect(pressed(watching, 'Go on', goOn(watching), notEnded())).rejects.toThrow(`${AT_REST} (covered by dialog "An open question"`);
    });
  });

  it('ends though the page keeps a standing connection open for news', async () => {
    await onPage(`<script>fetch('/slow/socket.io/?EIO=4&transport=polling')</script>`, async (watching) => {
      await expect(pressed(watching, 'Go on', goOn(watching), notEnded())).rejects.toThrow(AT_REST);
    });
  });

  it('ends though a page left behind gave up on a request nobody answered, or lost one', async () => {
    await onPage(`<script>fetch('/lost').catch(() => undefined); fetch('/slow').catch(() => undefined); const stop = new AbortController(); fetch('/slow/again', { signal: stop.signal }).catch(() => undefined); globalThis.giveUp = () => stop.abort();</script>`, async (watching) => {
      await watching.page.evaluate('giveUp()');
      await watching.page.goto(new URL('/elsewhere', watching.page.url()).toString());
      await expect(pressed(watching, 'Go on', goOn(watching), notEnded())).rejects.toThrow(AT_REST);
    });
  });

  it('says the caller\'s own reason when the caller has one', async () => {
    await onPage('', async (watching) => {
      await expect(pressed(watching, 'Go on', goOn(watching), async () => 'the instance stopped')).rejects.toThrow('Go on: the instance stopped');
    });
  });
});

describe('a wait for what the page itself draws, while more may come', () => {
  it('goes on while a request is unanswered, however many looks that takes', async () => {
    await onPage(`<script>${drawsLater} fetch('/slow').then(draw)</script>`, async (watching, answers) => {
      await pressed(watching, 'Go on', goOn(watching), onLastLook(answers.slowly));
      await wentOn(watching);
    });
  });

  it('goes on while what the page reads keeps changing, as a deploy\'s progress does', async () => {
    await onPage(`<p id="step"></p><script>${drawsLater} let step = 0; globalThis.deploy = () => { step += 1; document.querySelector('#step').textContent = 'step ' + step; if (step === ${LOOKS}) draw(); };</script>`, async (watching) => {
      await pressed(watching, 'Go on', goOn(watching), async () => { await watching.page.evaluate('deploy()'); return undefined; });
      await wentOn(watching);
    });
  });

  it('goes on while a request the network lost has not been asked again', async () => {
    await onPage(`<script>${drawsLater} fetch('/lost').catch(() => undefined); globalThis.come = draw;</script>`, async (watching) => {
      await pressed(watching, 'Go on', goOn(watching), onLastLook(() => watching.page.evaluate('come()')));
      await wentOn(watching);
    });
  });

  it('goes on while something that leaves by itself covers the control', async () => {
    await onPage(`${LATER}<div id="toast" style="position:fixed;inset:0">Saved</div>`, async (watching) => {
      await pressed(watching, 'Go on', goOn(watching), onLastLook(() => watching.page.evaluate('document.querySelector("#toast").remove()')));
      await wentOn(watching);
    });
  });

  it('goes on while the control is disabled for a request on its way, then presses it', async () => {
    await onPage(`${LATER.replace('<button', '<button disabled')}<script>fetch('/slow').then(() => { document.querySelector('button').disabled = false; })</script>`, async (watching, answers) => {
      await pressed(watching, 'Go on', goOn(watching), onLastLook(answers.slowly));
      await wentOn(watching);
    });
  });

  it('never ends a wait for what someone or something else brings, which is waited for with seen', async () => {
    await onPage(`<script>${drawsLater} globalThis.come = draw;</script>`, async (watching) => {
      await seen(watching, 'what the server will say', goOn(watching), onLastLook(() => watching.page.evaluate('come()')));
      expect(await goOn(watching).count()).toBe(1);
    });
  });
});

describe('someone coming back to an app after it ended their session', () => {
  it('may be refused with the session that ended while they sign in again, and for nothing else, then or after', async () => {
    await visiting((request, response) => {
      response.statusCode = request.url === '/old' ? 401 : request.url === '/broken' ? 500 : 200;
      response.setHeader('content-type', 'text/html');
      response.end('<html><body>here</body></html>');
    }, async (watching) => {
      const ask = (path: string) => watching.page.evaluate(async (at) => (await fetch(at)).status, path);
      expect(await returning(watching, async () => [await ask('/old'), await ask('/broken')])).toEqual([401, 500]);
      expect(watching.problems).toEqual(['500 GET /broken']);
      await ask('/old');
      expect(watching.problems).toEqual(['500 GET /broken', '401 GET /old']);
      await expect(returning(watching, async () => { throw new Error('the app is gone'); })).rejects.toThrow('the app is gone');
      await ask('/old');
      expect(watching.problems).toHaveLength(3);
    });
  });
});

describe('a page left blank because this computer\'s network changed while it loaded', () => {
  async function losing(said: string[], error: string, loads: { times: number }, look: (watching: Watched) => Promise<void>): Promise<void> {
    vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); });
    let losingIt = true;
    const answer = (request: IncomingMessage, response: ServerResponse): void => {
      if (request.url === '/app.js') {
        if (losingIt) { request.socket.destroy(); return; }
        response.setHeader('content-type', 'text/javascript');
        response.end('document.body.textContent = "your projects"');
        return;
      }
      loads.times += 1;
      response.setHeader('content-type', 'text/html');
      response.end('<html><body><script type="module" src="/app.js"></script></body></html>');
    };
    try {
      await visiting(answer, async (watching, at) => {
        await until('the script lost', async () => (watching.recent!.responses.some((line) => line.startsWith('failed GET /app.js')) ? true : waiting('not yet')));
        losingIt = false;
        (watching.page as unknown as { emit(event: string, request: unknown): void }).emit('requestfailed', { method: () => 'GET', url: () => `${at}/app.js`, resourceType: () => 'script', failure: () => ({ errorText: error }) });
        await look(watching);
      });
    } finally {
      vi.restoreAllMocks();
    }
  }

  it('is loaded again, as a person would, and says so', async () => {
    const said: string[] = [];
    const loads = { times: 0 };
    await losing(said, 'net::ERR_NETWORK_CHANGED', loads, async (watching) => {
      let looks = 0;
      await seen(watching, 'their projects', watching.page.getByText('your projects'), async () => { looks += 1; return looks > 3 && loads.times === 1 ? 'the page stays blank' : undefined; });
    });
    expect(loads.times).toBe(2);
    expect(said.some((line) => line.includes('loading it again: this computer\'s network changed while it loaded, and the browser lost /app.js'))).toBe(true);
  });

  it('is left as it is when its scripts were lost for any other reason, which a person would meet too', async () => {
    const said: string[] = [];
    const loads = { times: 0 };
    await losing(said, 'net::ERR_CONNECTION_REFUSED', loads, async (watching) => {
      let looks = 0;
      await expect(seen(watching, 'their projects', watching.page.getByText('your projects'), async () => { looks += 1; return looks > 1 ? 'the page stays blank' : undefined; })).rejects.toThrow('their projects: the page stays blank');
    });
    expect(loads.times).toBe(1);
  });

  it('is loaded again when it is Koala\'s own, which says it could not load, though the suite waits on it without the watch\'s own waits', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let loads = 0;
    try {
      await visiting(koalasPage((request, response) => {
        loads += 1;
        if (loads === 1) request.socket.destroy();
        else script(response, 'document.getElementById("root").textContent = "your projects"');
      }), async (watching, at) => {
        await watching.page.getByRole('button', { name: 'Load again' }).waitFor();
        (watching.page as unknown as { emit(event: string, request: unknown): void }).emit('requestfailed', { method: () => 'GET', url: () => `${at}/src/main.tsx`, resourceType: () => 'script', failure: () => ({ errorText: 'net::ERR_NETWORK_CHANGED' }) });
        let looks = 0;
        await until('their projects', async () => ((await watching.page.getByText('your projects').isVisible()) ? true : waiting('not drawn')), async () => { looks += 1; return looks > 5 && loads === 1 ? 'the page was never loaded again' : undefined; });
        expect(loads).toBe(2);
      });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('what a failed step leaves of a page', () => {
  it('holds what it shows, what it reported, the requests it lost and those still unanswered', async () => {
    await visiting((request, response) => {
      if (request.url!.startsWith('/silent')) return;
      if (request.url === '/lost') { request.socket.destroy(); return; }
      response.setHeader('content-type', 'text/html');
      response.end('<html><body><p>Sign in</p><script>console.error("no session"); fetch("/lost").catch(() => { document.title = "lost"; }); fetch("/silent?token=made-up-value");</script></body></html>');
    }, async (watching, at) => {
      await watching.page.waitForFunction('document.title === "lost"');
      const left = await whatPageLeft(watching, 'the page', join(aPlace(), 'left.png'));
      expect(left).toContain(`── the page at ${at}/ (screenshot `);
      expect(left).toContain('\nSign in\n');
      expect(left).toContain('── what it reported ──\nconsole: no session\n');
      expect(left).toMatch(/── requests refused or lost ──\n(.*\n)*failed GET \/lost: net::/);
      expect(left).toMatch(/── requests still unanswered ──\nGET \/silent$/);
      expect(left).not.toContain('made-up-value');
    });
  });

  it('says a page that is gone could not be read, never that it was blank', async () => {
    await visiting((_request, response) => { response.setHeader('content-type', 'text/html'); response.end('<html><body>Sign in</body></html>'); }, async (watching) => {
      await watching.page.close();
      const left = await whatPageLeft(watching, 'the page', join(aPlace(), 'left.png'));
      expect(left).toMatch(/\(no screenshot: .*closed/);
      expect(left).toMatch(/\nits text could not be read: .*closed/);
      expect(left).toMatch(/── what it reported ──\nnothing\n/);
    });
  });
});
