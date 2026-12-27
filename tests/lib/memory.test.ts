import { describe, expect, it } from 'vitest';
import { memoryNow } from './memory.js';

describe('the memory a computer has', () => {
  it('is read in MB from what the kernel says it can still give and holds in all', () => {
    expect(memoryNow('MemTotal:       65615872 kB\nMemFree:        12000000 kB\nMemAvailable:   16467968 kB\n')).toEqual({ totalMB: 64078, availableMB: 16082 });
  });

  it('is refused when the kernel does not say it, never taken as none', () => {
    expect(() => memoryNow('MemTotal: 1024 kB\n')).toThrow('/proc/meminfo has no MemAvailable');
  });
});
