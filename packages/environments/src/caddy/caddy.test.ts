import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { testCaddyPlace } from '../../testing/caddy-place.js';
import { caddyPlaceOf } from './caddy.js';

describe('where root\'s Caddy is placed', () => {
  it('is refused when its admin socket could not be reached from here, saying how long the path is and what to do', () => {
    const folder = join('/tmp', 'x'.repeat(100));
    const place = testCaddyPlace(folder);
    expect(() => caddyPlaceOf(place)).toThrow(`Caddy's admin socket would be ${join(folder, 'admin', 'admin.sock')}, which is ${join(folder, 'admin', 'admin.sock').length} bytes, and a unix socket's path holds at most 107; place Caddy in a shorter folder`);
  });

  it('is taken when its admin socket path fits', () => {
    const place = testCaddyPlace('/tmp/short');
    expect(caddyPlaceOf(place)).toEqual(place);
  });
});
