import { pictureTypeOf } from './pictures.js';

export const MOST_GIF_SIDE = 4096;
export const MOST_GIF_FRAMES = 2000;
export const MOST_GIF_PIXELS = 1_000_000_000;

const SCREEN = 6;
const FIRST_BLOCK = 13;
const EXTENSION = 0x21;
const FRAME = 0x2c;
const FRAME_HEAD = 10;
const END = 0x3b;

const NOT_ONE = 'it is not a gif';
const CUT = 'it is cut short or damaged';

const coloursAfter = (flags: number): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);

function pastBlocks(bytes: Buffer, from: number): number | undefined {
  let at = from;
  while (at < bytes.length) {
    const size = bytes[at]!;
    at += size + 1;
    if (size === 0) return at;
  }
  return undefined;
}

export function gifProblem(bytes: Buffer): string | undefined {
  if (pictureTypeOf(bytes) !== 'image/gif') return NOT_ONE;
  if (bytes.length < FIRST_BLOCK) return CUT;
  const canvas = { width: bytes.readUInt16LE(SCREEN), height: bytes.readUInt16LE(SCREEN + 2) };
  if (canvas.width === 0 || canvas.height === 0) return CUT;
  const tooWide = `it is more than ${MOST_GIF_SIDE} pixels across or down`;
  if (Math.max(canvas.width, canvas.height) > MOST_GIF_SIDE) return tooWide;
  let frames = 0;
  let pixels = 0;
  let at = FIRST_BLOCK + coloursAfter(bytes[SCREEN + 4]!);
  while (at < bytes.length && bytes[at] !== END) {
    let data = at + 2;
    if (bytes[at] === FRAME) {
      if (at + FRAME_HEAD > bytes.length) return CUT;
      const width = Math.max(canvas.width, bytes.readUInt16LE(at + 1) + bytes.readUInt16LE(at + 5));
      const height = Math.max(canvas.height, bytes.readUInt16LE(at + 3) + bytes.readUInt16LE(at + 7));
      if (Math.max(width, height) > MOST_GIF_SIDE) return tooWide;
      frames += 1;
      pixels += width * height;
      if (frames > MOST_GIF_FRAMES) return `it has more than ${MOST_GIF_FRAMES} pictures in it`;
      if (pixels > MOST_GIF_PIXELS) return 'it would take too much memory to play';
      data = at + FRAME_HEAD + coloursAfter(bytes[at + 9]!) + 1;
    } else if (bytes[at] !== EXTENSION) {
      return CUT;
    }
    const next = pastBlocks(bytes, data);
    if (next === undefined) return CUT;
    at = next;
  }
  return frames > 0 ? undefined : CUT;
}
