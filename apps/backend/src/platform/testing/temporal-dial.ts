import { vi } from 'vitest';

export const dialStandIn = { temporalDial: (subject: string) => ({ address: 'temporal.test:7233', subject }) };

export async function connectingWith(connect: () => Promise<unknown>): Promise<Record<string, unknown>> {
  return { ...(await vi.importActual<Record<string, unknown>>('@koala/engine-core/temporal')), connectTemporal: connect };
}
