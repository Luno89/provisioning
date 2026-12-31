import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { chromium, type FrameLocator, type Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { policyText } from '../../apps/backend/src/platform/lib/csp.js';
import { drawnBy } from './drawn-component.js';
import { onLoopback } from './loopback.js';

const STYLES = ':root{--gap:12px}body{margin:0}.card{margin:var(--gap) auto;padding:calc(var(--gap)*2);max-width:420px;background:url(/api/background)}.btn{color:green}@media(max-width:500px){.card{border:4px solid red}}';
const KOALAS = `<!DOCTYPE html><html lang="en"><head><style>${STYLES}</style></head><body><main class="card"><h1>Pay by card</h1><p>Total 42</p><button type="button" class="btn">Pay</button><button type="button" class="btn">Cancel</button><a href="/api/account">Your account</a><p data-gjs-script="window.top.ran = true">Thank you</p><script>window.top.ran = true</script></main></body></html>`;

const LAYOUT = '.fixed{position:fixed}.inset-0{inset:0}.flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1}.min-h-0{min-height:0}.h-full{height:100%}.max-w-full{max-width:100%}.justify-center{justify-content:center}';

const viewer = () => drawnBy(`
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { OpenedDesign } from './src/features/projects/components/Designs/DesignViewer';
  const at = '2026-12-29T10:00:00Z';
  const design = (versions) => ({ id: 'd1', title: 'Paying', conversationId: 'c1', roomTitle: 'Talk', stands: 'waiting', createdAt: at, updatedAt: at, options: [{ id: 'o1', name: 'Green', versions: versions.map((number) => ({ number, by: 'Koala', at, pages: ['Pay'] })) }] });
  const root = createRoot(document.getElementById('root'));
  window.draw = (versions) => root.render(
    <QueryClientProvider key={versions.length} client={new QueryClient()}>
      <OpenedDesign projectId="p1" design={design(versions)} optionId="o1" approves={false} edits onClose={() => root.render(<p>Back to the talk</p>)} />
    </QueryClientProvider>,
  );
`);

const FRAME = 'iframe.gjs-frame';
const onIt = (page: Page): FrameLocator => page.getByTestId('page-editor').frameLocator(FRAME);
const styleOf = (inside: FrameLocator, name: string, style: string): Promise<string> =>
  inside.getByRole('button', { name }).evaluate((element, asked) => (globalThis as unknown as { getComputedStyle(of: unknown): { getPropertyValue(name: string): string } }).getComputedStyle(element).getPropertyValue(asked), style);

describe('a page Koala wrote, changed by hand in a browser', () => {
  it('is moved, retyped, coloured and spaced, saved as a new version, and opened again as it was left, reaching nothing of the Koala on the way', async () => {
    const kept: string[] = [KOALAS];
    const asked: string[] = [];
    const { script, styles } = await viewer();
    const server = createServer((request, response) => {
      const { pathname, searchParams } = new URL(request.url!, 'http://koala');
      if (pathname !== '/') asked.push(`${request.method} ${pathname}`);
      const answer = (type: string, body: string) => response.writeHead(200, { 'content-type': type, 'content-security-policy': policyText() }).end(body);
      if (pathname === '/drawn.js') return answer('text/javascript', script);
      if (pathname === '/drawn.css') return answer('text/css', `${styles}${LAYOUT}`);
      if (pathname === '/api/projects/p1/designs/d1/pages') return answer('application/json', JSON.stringify({ pages: [{ name: 'Pay', html: kept[Number(searchParams.get('version')) - 1] }] }));
      if (pathname === '/api/projects/p1/designs/d1/versions') {
        void json(request).then((body) => {
          kept.push((body as { pages: { html: string }[] }).pages[0]!.html);
          answer('application/json', JSON.stringify({ version: kept.length }));
        });
        return undefined;
      }
      return answer('text/html', '<!DOCTYPE html><title>Koala</title><link rel="stylesheet" href="/drawn.css"><div id="root"></div><script src="/drawn.js"></script>');
    });
    const koala = `http://127.0.0.1:${await onLoopback(server)}`;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(0);
      const elsewhere: string[] = [];
      page.on('request', (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith(koala)) elsewhere.push(request.url()); });
      await page.goto(koala);
      await page.evaluate('window.draw([1])');
      await page.getByRole('button', { name: 'Edit' }).click();
      const inside = onIt(page);
      const heading = inside.getByRole('heading');

      await heading.dblclick();
      await page.keyboard.press('Control+a');
      await page.keyboard.type('Pay now');
      await page.keyboard.press('Tab');

      await inside.getByRole('button', { name: 'Cancel' }).click();
      await page.getByLabel('Text colour').fill('#cc0000');
      await page.getByLabel('Space inside it').fill('20');
      expect([await styleOf(inside, 'Cancel', 'color'), await styleOf(inside, 'Cancel', 'padding-left')]).toEqual(['rgb(204, 0, 0)', '20px']);
      expect(await styleOf(inside, 'Pay', 'color')).toBe('rgb(0, 128, 0)');

      const handle = (await page.locator('.koala-move').boundingBox())!;
      const target = (await heading.boundingBox())!;
      await page.mouse.move(handle.x + 5, handle.y + 5);
      await page.mouse.down();
      await page.mouse.move(target.x + 30, target.y + 20, { steps: 10 });
      await page.mouse.move(target.x + 30, target.y + 2, { steps: 5 });
      await page.mouse.up();
      await page.getByText('Your changes are not saved yet.').waitFor();

      await page.getByRole('button', { name: 'Phone' }).click();
      expect((await page.locator(FRAME).boundingBox())!.width).toBe(390);
      expect(await inside.locator('main').evaluate((element) => (globalThis as unknown as { getComputedStyle(of: unknown): { borderTopWidth: string } }).getComputedStyle(element).borderTopWidth)).toBe('4px');

      await page.getByRole('button', { name: 'Save as a new version' }).click();
      await page.getByText('Back to the talk').waitFor();
      expect(kept[1]).toBe(`<!DOCTYPE html><html lang="en"><head><style>${STYLES}</style></head><body><main class="card"><button type="button" class="btn" style="color:#cc0000;padding:20px;">Cancel</button><h1>Pay now</h1><p>Total 42</p><button type="button" class="btn">Pay</button><a href="/api/account">Your account</a><p data-gjs-script="window.top.ran = true">Thank you</p></main></body></html>`);

      await page.evaluate('window.draw([1, 2])');
      await page.getByRole('button', { name: 'Edit' }).click();
      expect(await onIt(page).getByRole('heading').innerText()).toBe('Pay now');
      expect(await styleOf(onIt(page), 'Cancel', 'color')).toBe('rgb(204, 0, 0)');
      expect(await page.getByRole('button', { name: 'Save as a new version' }).isDisabled()).toBe(true);

      expect(await page.evaluate('window.ran')).toBeUndefined();
      expect(elsewhere).toEqual([]);
      expect(asked.filter((line) => !line.includes('/drawn.'))).toEqual(['GET /api/projects/p1/designs/d1/pages', 'POST /api/projects/p1/designs/d1/versions', 'GET /api/projects/p1/designs/d1/pages']);
    } finally {
      await browser.close();
      server.closeAllConnections();
      server.close();
    }
  });
});
