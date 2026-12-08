import { describe, expect, it } from 'vitest';
import { registerDescription, stepOf } from './index.js';

describe('the registry of dependency descriptions', () => {
  it('makes the step a description gives for a place, and refuses a second registration of one id', () => {
    registerDescription('registry-test', (place) => ({ id: `registry-test-${place.name ?? ''}`, title: 'a described step', check: async () => ({ done: true }), apply: async () => undefined, remove: async () => undefined }));
    expect(stepOf({ description: 'registry-test', place: { name: 'one' } }).id).toBe('registry-test-one');
    expect(() => registerDescription('registry-test', () => { throw new Error('never described'); })).toThrow('a description registry-test is registered already; each description is registered once');
  });

  it('refuses a record whose description no one registered, naming it and its place', () => {
    expect(() => stepOf({ description: 'registry-unregistered', place: { name: 'x' } })).toThrow('no description registry-unregistered is registered, so what a test run applied with it ({"name":"x"}) cannot be removed');
  });
});
