import { describe, expect, it } from 'vitest';
import { procedureSavePath } from './save-procedure.js';

describe('where a live suite saves a procedure', () => {
  it('says which contents it replaces when the Koala already holds one under that id', () => {
    expect(procedureSavePath('mine', { status: 200, body: JSON.stringify({ procedure: {}, contentName: 'abc' }) })).toBe('/api/procedures/mine?from=abc');
  });

  it('says nothing when there is none yet, or when an older release names no contents', () => {
    expect(procedureSavePath('mine', { status: 404, body: '{}' })).toBe('/api/procedures/mine');
    expect(procedureSavePath('mine', { status: 200, body: JSON.stringify({ procedure: {} }) })).toBe('/api/procedures/mine');
  });

  it('fails on any other answer, quoting it, rather than saving blind', () => {
    expect(() => procedureSavePath('mine', { status: 502, body: 'bad gateway' })).toThrow('502 bad gateway');
  });
});
