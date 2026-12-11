import type { Source } from '@koala/engine-core/until';
import type { MongoHeard } from '../lib/setup-waits.js';

export function mongoSays(...heard: MongoHeard[]): Source<MongoHeard> & { closed: () => boolean } {
  let closed = false;
  const source = (listener: Parameters<Source<MongoHeard>>[0]) => {
    queueMicrotask(() => { for (const one of heard) listener.change(one); });
    return { close: () => { closed = true; } };
  };
  return Object.assign(source, { closed: () => closed });
}
