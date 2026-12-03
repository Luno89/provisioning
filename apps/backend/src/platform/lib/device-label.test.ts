import { describe, expect, it } from 'vitest';
import { deviceLabel } from './device-label.js';

describe('a device', () => {
  it('is named by its browser and system, never by anything else it sends', () => {
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1')).toBe('Safari on iPhone or iPad');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36')).toBe('Chrome on Linux');
    expect(deviceLabel(undefined)).toBe('A browser on a device');
  });
});
