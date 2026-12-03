import type { LocalAgentDeviceMetadata, MeshRefusal } from '../../platform/index.js';

export type MeshHeld = Pick<LocalAgentDeviceMetadata, 'meshIp' | 'meshRefusal'>;

export interface MeshChange {
  set: { meshIp?: string; meshRefusal?: MeshRefusal };
  unset: Array<'meshIp' | 'meshRefusal'>;
  when: { meshIp: string | null };
}

const notGiven = (ip: string): string =>
  `Koala's private network does not give ${ip} to one of your machines, so Koala does not take it as this machine's address`;

const noLongerGiven = (ip: string): string =>
  `Koala's private network no longer gives ${ip} to one of your machines, so Koala stopped trusting it as this machine's address`;

const whileHolding = (device: MeshHeld): MeshChange['when'] => ({ meshIp: device.meshIp ?? null });

export function meshReported(device: MeshHeld, reported: string, held: readonly string[], at: string): MeshChange | undefined {
  if (held.includes(reported)) {
    return device.meshIp === reported && !device.meshRefusal ? undefined : { set: { meshIp: reported }, unset: ['meshRefusal'], when: whileHolding(device) };
  }
  const reason = notGiven(reported);
  if (!device.meshIp && device.meshRefusal?.reason === reason) return undefined;
  return { set: { meshRefusal: { reason, at } }, unset: ['meshIp'], when: whileHolding(device) };
}

export function meshRechecked(device: MeshHeld, held: readonly string[], at: string): MeshChange | undefined {
  if (!device.meshIp || held.includes(device.meshIp)) return undefined;
  return { set: { meshRefusal: { reason: noLongerGiven(device.meshIp), at } }, unset: ['meshIp'], when: whileHolding(device) };
}
