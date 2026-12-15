import { describe, expect, it } from 'vitest';
import { asSetup } from '@koala/provision/testing/setup-failed';

describe('a file whose tests pass while the layer\'s setup fails beside them', () => {
  it('passes', () => {
    void asSetup(() => Promise.reject(new Error('the layer\'s Temporal ended')));
    expect(1).toBe(1);
  });
});
