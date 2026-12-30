import { describe, expect, it } from 'vitest';
import { NotPublicError } from '../../platform/index.js';
import { MOST_PICTURE_BYTES } from '../lib/pictures.js';
import { gifOf } from '../testing/gifs.js';
import { fetchPicture } from './fetched-picture.js';

const LINK = 'https://pictures.example.test/party.gif';
const GIF = gifOf();

const going = () => new AbortController().signal;
const from = (answer: () => Response | Promise<Response>) => fetchPicture(LINK, going(), async () => answer());

function endless() {
  let sent = 0;
  const chunk = new Uint8Array(1024 * 1024);
  chunk.set(GIF);
  const body = new ReadableStream<Uint8Array>({ pull: (to) => { sent += chunk.byteLength; to.enqueue(chunk); } });
  return { body, sent: () => sent };
}

describe('what comes of a picture asked for by its link', () => {
  it('is its bytes, and what they are rather than what the site calls them', async () => {
    expect(await from(() => new Response(new Uint8Array(GIF), { headers: { 'content-type': 'text/html' } }))).toEqual({ ok: true, bytes: GIF, type: 'image/gif' });
  });

  it('is refused, saying why, when the site does not give it, it is no picture, or it is a gif Koala does not open', async () => {
    const refused = (why: string) => ({ ok: false, status: 400, why });
    expect(await from(() => new Response('gone', { status: 404 }))).toEqual(refused('The site answered 404 for that picture.'));
    expect(await from(() => new Response('<!doctype html>', { headers: { 'content-type': 'image/gif' } }))).toEqual(refused('What is at that link is not a picture Koala can show.'));
    expect(await from(() => new Response(null))).toEqual(refused('What is at that link is not a picture Koala can show.'));
    expect(await from(() => new Response(new Uint8Array(gifOf({ width: 65535, height: 65535 }))))).toEqual(refused('Koala cannot show that gif: it is more than 4096 pixels across or down.'));
  });

  it('is refused as too big by what the site says before any of it is read, and by what it sends once that passes the limit', async () => {
    const tooBig = { ok: false, status: 400, why: 'That picture is larger than 25.0 MB, the most Koala keeps from a link.' };
    expect(await from(() => new Response(new Uint8Array(GIF), { headers: { 'content-length': String(MOST_PICTURE_BYTES + 1) } }))).toEqual(tooBig);
    const sending = endless();
    expect(await from(() => new Response(sending.body))).toEqual(tooBig);
    expect(sending.sent()).toBeLessThan(MOST_PICTURE_BYTES + 3 * 1024 * 1024);
  });

  it('says a link inside the private network is not fetched, without saying what is there, and that a site could not be reached', async () => {
    const notPublic = { ok: false, status: 400, why: 'Koala fetches pictures only from the open internet.' };
    expect(await from(() => { throw new NotPublicError('10.0.0.1'); })).toEqual(notPublic);
    expect(await fetchPicture('not a link', going(), async () => { throw new Error('nothing is fetched for that'); })).toEqual(notPublic);
    expect(await from(() => { throw new TypeError('fetch failed'); })).toEqual({ ok: false, status: 400, why: 'The site with that picture could not be reached.' });
  });

  it('ends as the asking did when the person leaves, and lets go of the site when it is done', async () => {
    const leaving = new AbortController();
    const signals: AbortSignal[] = [];
    const heard: typeof fetch = async (_url, init) => { signals.push(init!.signal!); return new Response(new Uint8Array(GIF)); };
    await fetchPicture(LINK, going(), heard);
    expect(signals[0]!.aborted).toBe(true);
    const gone = fetchPicture(LINK, leaving.signal, async () => { leaving.abort(new Error('they left')); throw new TypeError('aborted'); });
    await expect(gone).rejects.toThrow('they left');
  });
});
