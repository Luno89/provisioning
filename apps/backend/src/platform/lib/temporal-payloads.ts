import type { Client } from '@temporalio/client';
import type { CancelPayload } from './frozen-workers.js';

type Decodable = Parameters<Client['options']['loadedDataConverter']['payloadCodecs'][number]['decode']>[0];

export async function openPayloads(client: Pick<Client, 'options'>, payloads: readonly CancelPayload[]): Promise<unknown[]> {
  const { payloadCodecs, payloadConverter } = client.options.loadedDataConverter;
  let decoded = [...payloads] as Decodable;
  for (const codec of [...payloadCodecs].reverse()) decoded = await codec.decode(decoded);
  return decoded.map((payload) => payloadConverter.fromPayload(payload));
}
