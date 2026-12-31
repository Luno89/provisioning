import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { contentNameOf } from './canonical.js';

describe('the name of contents', () => {
  it('is the sha-256 of their one written form, the same for the same contents and another for any other', () => {
    expect(contentNameOf({ b: 1, a: 2 })).toBe(createHash('sha256').update('{"a":2,"b":1}').digest('hex'));
    expect(contentNameOf({ a: 2, b: 1 })).toBe(contentNameOf({ b: 1, a: 2 }));
    expect(contentNameOf({ a: 2, b: 2 })).not.toBe(contentNameOf({ a: 2, b: 1 }));
  });
});
