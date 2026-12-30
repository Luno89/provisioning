import { Readable } from 'node:stream';
import { sizeText } from '../lib/file-room.js';
import { gifProblem } from '../lib/gif.js';
import { MOST_PICTURE_BYTES, pictureTypeOf } from '../lib/pictures.js';
import { nameOf, type FilesRefusal } from '../lib/stored-files.js';

const ENOUGH_TO_TELL = 6;

export type PostedFile = { ok: true; gif: Buffer } | { ok: true; gif?: undefined; body: Readable } | FilesRefusal;

async function read(body: Readable, enough: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  if (body.readableEnded) return Buffer.alloc(0);
  for await (const part of body.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(part as Buffer);
    parts.push(bytes);
    size += bytes.length;
    if (size >= enough) break;
  }
  return Buffer.concat(parts);
}

function putBack(body: Readable, start: Buffer): Readable {
  if (body.readableEnded) return Readable.from([start]);
  body.unshift(start);
  return body;
}

export async function postedFile(path: string, body: Readable, size: number | undefined, contentType: string): Promise<PostedFile> {
  const refused = (why: string): PostedFile => {
    body.resume();
    return { ok: false, status: 400, why: `${nameOf(path)} was not kept: ${why}.` };
  };
  const start = await read(body, ENOUGH_TO_TELL);
  const saysGif = /\.gif$/i.test(path) || /^image\/gif\b/i.test(contentType);
  if (!saysGif && pictureTypeOf(start) !== 'image/gif') return { ok: true, body: putBack(body, start) };
  const tooBig = `it is larger than ${sizeText(MOST_PICTURE_BYTES)}, the most a gif may be`;
  if ((size ?? 0) > MOST_PICTURE_BYTES) return refused(tooBig);
  const gif = Buffer.concat([start, await read(body, MOST_PICTURE_BYTES - start.length + 1)]);
  if (gif.length > MOST_PICTURE_BYTES) return refused(tooBig);
  const problem = gifProblem(gif);
  return problem ? refused(problem) : { ok: true, gif };
}
