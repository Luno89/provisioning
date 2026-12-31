import { describe, expect, it } from 'vitest';
import { gifOf } from '../testing/gifs.js';
import { gifProblem, MOST_GIF_FRAMES, MOST_GIF_PIXELS, MOST_GIF_SIDE } from './gif.js';

const TOO_WIDE = 'it is more than 4096 pixels across or down';
const NOT_ONE = 'it is not a gif';
const CUT = 'it is cut short or damaged';

describe('whether a gif is one Koala can show', () => {
  it('takes a real one, still or moving, small or as large as is allowed', () => {
    expect(gifProblem(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'))).toBeUndefined();
    expect(gifProblem(gifOf({ width: 480, height: 270, frames: 120 }))).toBeUndefined();
    expect(gifProblem(gifOf({ width: MOST_GIF_SIDE, height: MOST_GIF_SIDE }))).toBeUndefined();
    expect(gifProblem(gifOf({ frames: MOST_GIF_FRAMES }))).toBeUndefined();
  });

  it('takes one that never says it ends, and one with more after its end, as every browser does', () => {
    expect(gifProblem(gifOf().subarray(0, -1))).toBeUndefined();
    expect(gifProblem(Buffer.concat([gifOf(), Buffer.from('and more')]))).toBeUndefined();
  });

  it('refuses what only starts as one, or is something else', () => {
    expect(gifProblem(Buffer.from('<!doctype html><script>1</script>'))).toBe(NOT_ONE);
    expect(gifProblem(Buffer.alloc(0))).toBe(NOT_ONE);
    expect(gifProblem(Buffer.from('GIF89a'))).toBe(CUT);
    expect(gifProblem(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40, 7)]))).toBe(CUT);
    expect(gifProblem(gifOf({ frames: 0 }))).toBe(CUT);
    expect(gifProblem(gifOf({ width: 0 }))).toBe(CUT);
  });

  it('refuses one cut short anywhere inside its last picture', () => {
    const whole = gifOf();
    for (let kept = 6; kept < whole.length - 1; kept += 1) expect([kept, gifProblem(whole.subarray(0, kept))]).toEqual([kept, CUT]);
  });

  it('refuses a small file that would open into a huge picture: too wide, too many pictures, or too much of both', () => {
    expect(gifProblem(gifOf({ width: MOST_GIF_SIDE + 1 }))).toBe(TOO_WIDE);
    expect(gifProblem(gifOf({ height: 65535 }))).toBe(TOO_WIDE);
    expect(gifProblem(gifOf({ frames: MOST_GIF_FRAMES + 1 }))).toBe('it has more than 2000 pictures in it');
    const frames = Math.floor(MOST_GIF_PIXELS / (MOST_GIF_SIDE * MOST_GIF_SIDE)) + 1;
    expect(gifProblem(gifOf({ width: MOST_GIF_SIDE, height: MOST_GIF_SIDE, frames }))).toBe('it would take too much memory to play');
  });

  it('measures the pictures inside, not only what the start of the file says', () => {
    expect(gifProblem(gifOf({ width: 1, height: 1, frameWidth: 65535, frameHeight: 65535 }))).toBe(TOO_WIDE);
    expect(gifProblem(gifOf({ width: 1, height: 1, frameWidth: 100, left: 65000 }))).toBe(TOO_WIDE);
  });
});
