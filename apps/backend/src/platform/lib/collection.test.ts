import { describe, expect, it } from 'vitest';
import { fieldChanges, fromDoc, toDoc } from './collection.js';

describe('a record as Mongo keeps it and as Koala reads it', () => {
  it('reads Mongo\'s _id as the record\'s id, whatever its type, and keeps no _id', () => {
    expect(fromDoc({ _id: 'd1', name: 'shop' })).toEqual({ id: 'd1', name: 'shop' });
    expect(fromDoc({ _id: 42, name: 'blog' })).toEqual({ id: '42', name: 'blog' });
  });

  it('keeps an id the record carried itself when Mongo gave none, and an empty one when there is neither', () => {
    expect(fromDoc({ id: 'own', name: 'shop' })).toEqual({ id: 'own', name: 'shop' });
    expect(fromDoc({ _id: null, name: 'shop' })).toEqual({ id: '', name: 'shop' });
  });

  it('reads nothing found as nothing', () => {
    expect(fromDoc(null)).toBeNull();
    expect(fromDoc(undefined)).toBeNull();
  });

  it('writes a record back under _id, reading back as it was', () => {
    const record = { id: 'd1', name: 'shop' };
    expect(fromDoc(toDoc(record))).toEqual(record);
  });

  it('sets the fields given and unsets those given as undefined', () => {
    expect(fieldChanges({ name: 'shop', waiting: undefined })).toEqual({ $set: { name: 'shop' }, $unset: { waiting: '' } });
    expect(fieldChanges({})).toEqual({});
  });
});
