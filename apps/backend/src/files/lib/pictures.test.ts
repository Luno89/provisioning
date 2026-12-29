import { describe, expect, it } from 'vitest';
import { MOST_PICTURE_BYTES, nameForPicture, numberedPath, pictureTypeOf } from './pictures.js';

describe('what a picture is, by its own bytes', () => {
  it('knows a gif, a png, a jpeg and a webp', () => {
    expect(pictureTypeOf(Buffer.from('GIF89a......'))).toBe('image/gif');
    expect(pictureTypeOf(Buffer.from('GIF87a......'))).toBe('image/gif');
    expect(pictureTypeOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(pictureTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(pictureTypeOf(Buffer.from('RIFF\u0001\u0002\u0003\u0004WEBPVP8 '))).toBe('image/webp');
  });

  it('knows nothing else as one: a page, a drawing that can carry a script, a sound in the same wrapper, or nothing', () => {
    for (const bytes of ['<!doctype html><html>', '<svg xmlns="http://www.w3.org/2000/svg">', 'RIFF\u0001\u0002\u0003\u0004WAVEfmt ', 'GIF', '']) {
      expect(pictureTypeOf(Buffer.from(bytes))).toBeUndefined();
    }
  });

  it('may be 25 MB at most', () => {
    expect(MOST_PICTURE_BYTES).toBe(25 * 1024 * 1024);
  });
});

describe('the name a fetched picture is kept under', () => {
  it('ends as what the picture is, whatever its link said', () => {
    expect(nameForPicture('chats/c1/party.gif', 'image/gif')).toBe('chats/c1/party.gif');
    expect(nameForPicture('chats/c1/party.GIF', 'image/gif')).toBe('chats/c1/party.GIF');
    expect(nameForPicture('chats/c1/party.gif', 'image/webp')).toBe('chats/c1/party.webp');
    expect(nameForPicture('photo.jpeg', 'image/jpeg')).toBe('photo.jpeg');
    expect(nameForPicture('v1.2/party', 'image/png')).toBe('v1.2/party.png');
  });

  it('takes a number before its ending when the name is taken', () => {
    expect(numberedPath('chats/c1/party.gif', 1)).toBe('chats/c1/party.gif');
    expect(numberedPath('chats/c1/party.gif', 2)).toBe('chats/c1/party (2).gif');
    expect(numberedPath('v1.2/party', 3)).toBe('v1.2/party (3)');
  });
});
