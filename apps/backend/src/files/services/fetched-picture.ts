import { NotPublicError, publicFetch } from '../../platform/index.js';
import { sizeText } from '../lib/file-room.js';
import { gifProblem } from '../lib/gif.js';
import { MOST_PICTURE_BYTES, pictureTypeOf, type Picture } from '../lib/pictures.js';

export type FetchedPicture = ({ ok: true } & Picture) | { ok: false; status: 400; why: string };

const refused = (why: string): FetchedPicture => ({ ok: false, status: 400, why });

const NOT_PUBLIC = 'Koala fetches pictures only from the open internet.';
const TOO_BIG = `That picture is larger than ${sizeText(MOST_PICTURE_BYTES)}, the most Koala keeps from a link.`;

export async function fetchPicture(url: string, leaving: AbortSignal, fetching: typeof fetch = publicFetch): Promise<FetchedPicture> {
  if (!URL.canParse(url)) return refused(NOT_PUBLIC);
  const done = new AbortController();
  const signal = AbortSignal.any([leaving, done.signal]);
  try {
    const response = await fetching(url, { signal, headers: { accept: 'image/*' } });
    if (!response.ok) return refused(`The site answered ${response.status} for that picture.`);
    if (Number(response.headers.get('content-length') ?? 0) > MOST_PICTURE_BYTES) return refused(TOO_BIG);
    const parts: Uint8Array[] = [];
    let size = 0;
    const body: ReadableStream<Uint8Array> | null = response.body;
    const reader = body?.getReader();
    for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
      size += read.value.byteLength;
      if (size > MOST_PICTURE_BYTES) return refused(TOO_BIG);
      parts.push(read.value);
    }
    const bytes = Buffer.concat(parts);
    const type = pictureTypeOf(bytes);
    if (!type) return refused('What is at that link is not a picture Koala can show.');
    const problem = type === 'image/gif' ? gifProblem(bytes) : undefined;
    return problem ? refused(`Koala cannot show that gif: ${problem}.`) : { ok: true, bytes, type };
  } catch (err) {
    leaving.throwIfAborted();
    return refused(err instanceof NotPublicError ? NOT_PUBLIC : 'The site with that picture could not be reached.');
  } finally {
    done.abort();
  }
}
