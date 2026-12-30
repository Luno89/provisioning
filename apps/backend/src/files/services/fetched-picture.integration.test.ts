import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { publicFetch } from '../../platform/index.js';
import { MOST_PICTURE_BYTES } from '../lib/pictures.js';
import { gifOf } from '../testing/gifs.js';
import { fetchPicture } from './fetched-picture.js';

const GIF = gifOf();

let server: http.Server;
let site = '';
let asked: http.IncomingHttpHeaders[] = [];
let closedEarly: Promise<void>;
let sawClose: () => void;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    asked.push(req.headers);
    if (req.url === '/party.gif') return res.setHeader('content-type', 'text/html').end(GIF);
    if (req.url === '/page.gif') return res.setHeader('content-type', 'image/gif').end('<!doctype html><script>1</script>');
    if (req.url === '/bomb.gif') return res.end(gifOf({ width: 65535, height: 65535 }));
    if (req.url === '/declared-big.gif') return res.setHeader('content-length', String(MOST_PICTURE_BYTES + 1)).write(GIF);
    if (req.url === '/endless.gif') {
      res.on('close', () => sawClose());
      const chunk = Buffer.concat([GIF, Buffer.alloc(1024 * 1024)]);
      const more = (): void => { while (!res.destroyed && res.write(chunk)); };
      res.on('drain', more);
      return more();
    }
    if (req.url === '/silent.gif') return res.on('close', () => sawClose()).writeHead(200).write(GIF);
    return res.writeHead(404).end('gone');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  site = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  asked = [];
  closedEarly = new Promise((resolve) => { sawClose = resolve; });
});

const going = () => new AbortController().signal;

describe('a picture fetched from a link', () => {
  it('is its bytes and what they are, whatever the site calls them, asked for with nothing about who wants it', async () => {
    expect(await fetchPicture(`${site}/party.gif`, going(), globalThis.fetch)).toEqual({ ok: true, bytes: GIF, type: 'image/gif' });
    expect(asked[0]).not.toHaveProperty('cookie');
    expect(asked[0]).not.toHaveProperty('referer');
    expect(asked[0]).not.toHaveProperty('authorization');
  });

  it('is refused when what is there is not a picture, though the site says it is', async () => {
    expect(await fetchPicture(`${site}/page.gif`, going(), globalThis.fetch)).toEqual({ ok: false, status: 400, why: 'What is at that link is not a picture Koala can show.' });
  });

  it('is refused when it is a small gif that would open into a huge one', async () => {
    expect(await fetchPicture(`${site}/bomb.gif`, going(), globalThis.fetch)).toEqual({ ok: false, status: 400, why: 'Koala cannot show that gif: it is more than 4096 pixels across or down.' });
  });

  it('is refused when the site does not give it', async () => {
    expect(await fetchPicture(`${site}/none.gif`, going(), globalThis.fetch)).toEqual({ ok: false, status: 400, why: 'The site answered 404 for that picture.' });
  });

  it('is refused when it is too big, by what the site says or by what it sends, and no more of it is read', async () => {
    const tooBig = { ok: false, status: 400, why: 'That picture is larger than 25.0 MB, the most Koala keeps from a link.' };
    expect(await fetchPicture(`${site}/declared-big.gif`, going(), globalThis.fetch)).toEqual(tooBig);
    expect(await fetchPicture(`${site}/endless.gif`, going(), globalThis.fetch)).toEqual(tooBig);
    await closedEarly;
  });

  it('is never fetched from this machine or the private network, and the refusal does not say what is there', async () => {
    for (const link of [`${site}/party.gif`, site.replace('127.0.0.1', 'localhost'), 'http://169.254.169.254/latest/a.gif', 'http://100.64.0.1/a.gif', 'file:///etc/a.gif', 'not a link']) {
      expect(await fetchPicture(link, going(), publicFetch)).toEqual({ ok: false, status: 400, why: 'Koala fetches pictures only from the open internet.' });
    }
    expect(asked).toEqual([]);
  });

  it('says it when the site cannot be reached', async () => {
    const refused: typeof fetch = async () => { throw new TypeError('fetch failed'); };
    expect(await fetchPicture('https://pictures.example.test/a.gif', going(), refused)).toEqual({ ok: false, status: 400, why: 'The site with that picture could not be reached.' });
  });

  it('is let go of when the person asking leaves', async () => {
    const leaving = new AbortController();
    const fetched = fetchPicture(`${site}/silent.gif`, leaving.signal, async (...given) => {
      const response = await globalThis.fetch(...given);
      leaving.abort();
      return response;
    });
    await expect(fetched).rejects.toMatchObject({ name: 'AbortError' });
    await closedEarly;
  });
});
