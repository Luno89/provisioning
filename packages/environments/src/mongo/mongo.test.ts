import { describe, expect, it } from 'vitest';
import { mongoPlaceOf } from './mongo.js';

describe('the place a Mongo description is recorded with', () => {
  it('names the binary, folder and port alone, so a described step is always a replica set, whatever else a place carries', () => {
    expect(mongoPlaceOf({ binary: '/b/mongod', dbPath: '/d', port: '1', standalone: 'true', replSet: 'x' })).toEqual({ binary: '/b/mongod', dbPath: '/d', port: '1' });
  });

  it('refuses a place that lacks one, naming what is missing', () => {
    expect(() => mongoPlaceOf({ binary: '/b/mongod' })).toThrow('lacks dbPath, port');
  });
});
