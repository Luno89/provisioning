import { randomUUID } from 'node:crypto';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { K3S_IMAGE } from '../src/k3s/k3s.js';
import type { K3sPlace } from './k3s-container.js';

export async function testK3sPlace(folder: string, image: string = K3S_IMAGE): Promise<K3sPlace> {
  return { image, name: `koala-k3s-${randomUUID().slice(0, 8)}`, folder, port: String(await portToHandOn()) };
}
