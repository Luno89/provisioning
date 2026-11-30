import { describe, expect, it } from 'vitest';
import { vmImageOf } from './vm-images.js';

const PINS = {
  components: [
    { kind: 'data', name: 'almalinux-10-genericcloud', version: '10.3-20261116.0', sha256: 'a'.repeat(64), source: 'https://repo.almalinux.org/almalinux/10/cloud/x86_64/images/AlmaLinux-10-GenericCloud-10.3-20261116.0.x86_64.qcow2' },
  ],
};

describe('the image a disposable VM boots', () => {
  it('is AlmaLinux 10 from its pinned source and checksum, signed in to as almalinux', () => {
    expect(vmImageOf('almalinux-10', PINS)).toEqual({
      url: 'https://repo.almalinux.org/almalinux/10/cloud/x86_64/images/AlmaLinux-10-GenericCloud-10.3-20261116.0.x86_64.qcow2',
      file: 'AlmaLinux-10-GenericCloud-10.3-20261116.0.x86_64.qcow2',
      sha256: 'a'.repeat(64),
      user: 'almalinux',
    });
  });

  it('is Ubuntu 22.04 for a machine, signed in to as ubuntu', () => {
    expect(vmImageOf('ubuntu-22.04', PINS)).toMatchObject({ file: 'ubuntu-22.04-server-cloudimg-amd64.img', user: 'ubuntu' });
  });

  it('refuses an image the pins file does not hold', () => {
    expect(() => vmImageOf('almalinux-10', { components: [] })).toThrow(/almalinux-10-genericcloud is not in dependencies.pins.json/);
  });
});
