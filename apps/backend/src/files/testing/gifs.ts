const word = (value: number): number[] => [value & 0xff, value >> 8];

const COLOURS = [0, 0, 0, 0xff, 0xff, 0xff];
const DELAY = [0x21, 0xf9, 4, 0, 10, 0, 0, 0];
const DOT = [2, 2, 0x44, 1, 0];

export interface GifShape {
  width?: number;
  height?: number;
  frames?: number;
  frameWidth?: number;
  frameHeight?: number;
  left?: number;
}

export function gifOf({ width = 1, height = 1, frames = 1, frameWidth = width, frameHeight = height, left = 0 }: GifShape = {}): Buffer {
  const frame = Buffer.from([...DELAY, 0x2c, ...word(left), ...word(0), ...word(frameWidth), ...word(frameHeight), 0, ...DOT]);
  return Buffer.concat([
    Buffer.from('GIF89a'),
    Buffer.from([...word(width), ...word(height), 0x80, 0, 0, ...COLOURS]),
    ...Array.from({ length: frames }, () => frame),
    Buffer.from([0x3b]),
  ]);
}
