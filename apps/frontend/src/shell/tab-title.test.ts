import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the browser tab', () => {
  it('is titled Koala', () => {
    const page = new DOMParser().parseFromString(readFileSync(join(import.meta.dirname, '..', '..', 'index.html'), 'utf8'), 'text/html');
    expect(page.title).toBe('Koala');
  });
});
