import { createServer, type RequestListener } from 'node:http';
import { chromium } from '@playwright/test';
import { onLoopback } from './loopback.js';
import { watched, type Watched } from './watched-page.js';

export async function visiting(answer: RequestListener, look: (watching: Watched, at: string) => Promise<void>, arrived: 'load' | 'commit' = 'load'): Promise<void> {
  const server = createServer(answer);
  const at = `http://127.0.0.1:${await onLoopback(server)}`;
  const browser = await chromium.launch();
  try {
    const watching = await watched(await browser.newContext(), {});
    await watching.page.goto(`${at}/`, { waitUntil: arrived });
    await look(watching, at);
  } finally {
    await browser.close();
    server.close();
  }
}
