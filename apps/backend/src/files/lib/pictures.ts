export type PictureType = 'image/gif' | 'image/png' | 'image/jpeg' | 'image/webp';

export interface Picture {
  bytes: Buffer;
  type: PictureType;
}

export { MOST_PICTURE_BYTES } from '@koala/engine-core/picture-limits';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

const ENDINGS: Record<PictureType, readonly [string, ...string[]]> = {
  'image/gif': ['.gif'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
};

export function pictureTypeOf(bytes: Buffer): PictureType | undefined {
  const start = bytes.toString('latin1', 0, 12);
  if (/^GIF8[79]a/.test(start)) return 'image/gif';
  if (bytes.subarray(0, PNG.length).equals(PNG)) return 'image/png';
  if (bytes.subarray(0, JPEG.length).equals(JPEG)) return 'image/jpeg';
  if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'image/webp';
  return undefined;
}

const endingAt = (path: string): number => {
  const dot = path.lastIndexOf('.');
  return dot > path.lastIndexOf('/') + 1 ? dot : path.length;
};

export function nameForPicture(path: string, type: PictureType): string {
  const at = endingAt(path);
  return ENDINGS[type].includes(path.slice(at).toLowerCase()) ? path : `${path.slice(0, at)}${ENDINGS[type][0]}`;
}

export function numberedPath(path: string, n: number): string {
  const at = endingAt(path);
  return n <= 1 ? path : `${path.slice(0, at)} (${n})${path.slice(at)}`;
}
