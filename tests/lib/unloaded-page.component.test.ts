import type { ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { koalasPage, script } from './koalas-page.js';
import { visiting } from './visited-page.js';

const DRAWN = 'document.getElementById("root").textContent = "Sign in"';

describe('Koala\'s page before its app has drawn anything', () => {
  it('says it is loading while its scripts are on their way, and gives way to the app', async () => {
    let arrive: ((response: ServerResponse) => void) | undefined;
    const asked = new Promise<ServerResponse>((done) => { arrive = done; });
    await visiting(koalasPage((_request, response) => { arrive!(response); }), async ({ page }) => {
      const app = await asked;
      expect(await page.locator('body').innerText()).toContain('Koala is loading');
      script(app, DRAWN);
      await page.getByText('Sign in', { exact: true }).waitFor();
      expect(await page.locator('body').innerText()).toBe('Sign in');
    }, 'commit');
  });

  it('says it could not load when the browser lost one of its scripts, and loads again when asked', async () => {
    let lost = true;
    await visiting(koalasPage((request, response) => {
      if (request.url === '/src/main.tsx') return script(response, `import "/src/part.js"; ${DRAWN}`);
      return lost ? void request.socket.destroy() : script(response, '');
    }), async ({ page }) => {
      expect(await page.locator('body').innerText()).toContain('Koala could not load: part of it did not reach this browser. Check your connection, then load it again.');
      lost = false;
      await page.getByRole('button', { name: 'Load again' }).click();
      await page.getByText('Sign in', { exact: true }).waitFor();
    });
  });

  it('says what stopped it when its app fails before drawing', async () => {
    await visiting(koalasPage((_request, response) => script(response, 'throw new Error("no place to keep the session")')), async ({ page }) => {
      expect(await page.locator('body').innerText()).toContain('Koala could not load: no place to keep the session');
      expect(await page.getByRole('button', { name: 'Load again' }).isVisible()).toBe(true);
    });
  });

  it('leaves the app as it is when something goes wrong once it has drawn', async () => {
    await visiting(koalasPage((_request, response) => script(response, `${DRAWN}; setTimeout(() => { document.title = "failed"; throw new Error("later"); })`)), async ({ page }) => {
      await page.waitForFunction('document.title === "failed"');
      expect(await page.locator('body').innerText()).toBe('Sign in');
    });
  });
});
