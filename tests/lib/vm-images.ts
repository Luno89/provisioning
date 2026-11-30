export type VmOs = 'almalinux-10' | 'ubuntu-22.04';

export interface VmImage {
  url: string;
  file: string;
  sha256?: string;
  user: string;
}

interface Pinned { name: string; sha256?: string; source?: string }

const PINNED: Partial<Record<VmOs, { pin: string; user: string }>> = {
  'almalinux-10': { pin: 'almalinux-10-genericcloud', user: 'almalinux' },
};

const UBUNTU_2204 = 'https://cloud-images.ubuntu.com/releases/22.04/release/ubuntu-22.04-server-cloudimg-amd64.img';

export function vmImageOf(os: VmOs, pins: { components: readonly Pinned[] }): VmImage {
  const pinned = PINNED[os];
  if (!pinned) return { url: UBUNTU_2204, file: UBUNTU_2204.split('/').at(-1)!, user: 'ubuntu' };
  const found = pins.components.find((component) => component.name === pinned.pin);
  if (!found?.source || !found.sha256) throw new Error(`${pinned.pin} is not in dependencies.pins.json with its source and sha256`);
  return { url: found.source, file: found.source.split('/').at(-1)!, sha256: found.sha256, user: pinned.user };
}
