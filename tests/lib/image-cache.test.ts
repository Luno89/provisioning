import { describe, expect, it } from 'vitest';
import { cachedImageForVm, dockerDaemonForVm, hostFromVm } from './image-cache.js';

describe('a VM pulling images through this computer\'s caches', () => {
  it('has its Docker ask the Docker Hub cache first, and takes the other caches without TLS', () => {
    const daemon = dockerDaemonForVm(hostFromVm());
    expect(daemon['registry-mirrors']).toEqual(['http://10.0.2.2:5101']);
    expect(daemon['insecure-registries']).toContain('10.0.2.2:5102');
    expect(daemon['insecure-registries']).toHaveLength(9);
  });

  it('names an image of another registry at that registry\'s cache, by the same digest', () => {
    expect(cachedImageForVm('ghcr.io/koala/mail:1.2@sha256:abc', hostFromVm())).toBe('10.0.2.2:5102/koala/mail:1.2@sha256:abc');
  });

  it('refuses an image of a registry no cache holds, naming it', () => {
    expect(() => cachedImageForVm('registry.example/mail:1', hostFromVm())).toThrow('no image cache on this computer holds registry.example, which registry.example/mail:1 comes from');
  });
});
