import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build, stop } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { onLoopback } from './loopback.js';

const FRONTEND = fileURLToPath(new URL('../../apps/frontend/', import.meta.url));

const MOCKUP = (koala: string) => `<!DOCTYPE html><html><head>
  <link rel="stylesheet" href="${koala}/api/sheet">
  <style>body{background:url("${koala}/api/background")} h1{color:rgb(0, 128, 0)}</style>
</head><body>
  <h1>Orders</h1>
  <img src="${koala}/api/picture" alt="">
  <iframe src="${koala}/api/framed"></iframe>
  <a href="${koala}/api/followed">Your account</a>
  <form action="${koala}/api/sent" method="post"><button>Sign in</button></form>
  <div><template shadowrootmode="open"><img src="${koala}/api/shadow" alt=""></template></div>
  <script>
    fetch('${koala}/api/session?' + document.cookie, { credentials: 'include' });
    try { parent.document.title = 'reached: ' + parent.document.cookie } catch { parent.postMessage('blocked', '*') }
    document.querySelector('h1').textContent = 'the script ran';
  </script>
</body></html>`;

const pageDrawing = async (): Promise<string> => {
  const built = await build({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { LockedFrame } from './src/features/projects/components/Designs/LockedFrame';
        window.draw = (html) => createRoot(document.getElementById('root')).render(<LockedFrame page={{ name: 'Orders', html }} width="390px" />);
      `,
      loader: 'tsx',
      resolveDir: FRONTEND,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  await stop();
  return built.outputFiles[0]!.text;
};

describe('the frame a design is opened in', () => {
  it('shows how the page looks, and reaches nothing of the Koala it is opened on: not its session, not one address, not even when pressed', async () => {
    const asked: string[] = [];
    const drawing = await pageDrawing();
    const server = createServer((request, response) => {
      if (request.url?.startsWith('/api/')) asked.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'koala_sid=the-session; Path=/' });
      response.end('<!DOCTYPE html><title>Koala</title><div id="root"></div>');
    });
    const koala = `http://127.0.0.1:${await onLoopback(server)}`;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(0);
      await page.goto(koala);
      await page.addScriptTag({ content: drawing });
      await page.evaluate(`new Promise((done) => {
        document.addEventListener('load', (event) => { if (event.target.tagName === 'IFRAME') done(); }, true);
        window.draw(${JSON.stringify(MOCKUP(koala))});
      })`);

      const inside = page.frameLocator('iframe[title="Orders, in a locked frame"]');
      const heading = inside.getByRole('heading');
      expect(await heading.innerText()).toBe('Orders');
      expect(await heading.evaluate((element) => (globalThis as unknown as { getComputedStyle(of: unknown): { color: string } }).getComputedStyle(element).color)).toBe('rgb(0, 128, 0)');
      expect(asked).toEqual([]);
      expect(await page.title()).toBe('Koala');

      await inside.getByText('Your account').click();
      await inside.getByRole('button', { name: 'Sign in' }).click();
      expect(await inside.getByText('Your account').innerText()).toBe('Your account');
      await page.evaluate('fetch("/api/the-koala-itself").then((answer) => answer.text())');
      expect(asked).toEqual(['GET /api/the-koala-itself']);
      expect(page.url()).toBe(`${koala}/`);
    } finally {
      await browser.close();
      server.closeAllConnections();
      server.close();
    }
  });
});
