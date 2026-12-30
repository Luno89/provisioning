import { describe, expect, it } from 'vitest';
import { canonicalJson } from './canonical.js';

describe('the one way contents are written down before they are named or compared', () => {
  it('is the same text whatever order the keys were in, and without the fields left undefined', () => {
    expect(canonicalJson({ b: { d: 1, c: undefined }, a: [2, { z: 1, y: 2 }] })).toBe('{"a":[2,{"y":2,"z":1}],"b":{"d":1}}');
  });

  it('orders keys by their characters, never by a language\'s own alphabet, so a machine set to another language writes them the same', () => {
    expect(canonicalJson({ a: 1, B: 2, ä: 3, Z: 4 })).toBe('{"B":2,"Z":4,"a":1,"ä":3}');
  });

  it('keeps the order of a list, since the order of a list means something', () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it('leaves out, at any depth, the fields it is told do not count', () => {
    expect(canonicalJson({ a: { updatedAt: 'x', b: 1 }, updatedAt: 'y' }, { leftOut: new Set(['updatedAt']) })).toBe('{"a":{"b":1}}');
  });

  it('writes one line for each part when it is asked to be read by a person', () => {
    expect(canonicalJson({ b: 1, a: [2] }, { indent: 2 })).toBe('{\n  "a": [\n    2\n  ],\n  "b": 1\n}');
  });
});
