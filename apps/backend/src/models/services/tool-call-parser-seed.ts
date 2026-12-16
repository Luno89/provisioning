import { PINNED_MODEL_IMAGES, type PinnedImageToolParserSpec } from '../../platform/index.js';
import type { ModelsStore } from '../store.js';

const sameParsers = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export async function seedToolCallParsers(
  store: Pick<ModelsStore, 'listImageToolParsers' | 'saveImageToolParsers' | 'deleteImageToolParsers'>,
  pinned: readonly PinnedImageToolParserSpec[] = PINNED_MODEL_IMAGES,
  now: () => string = () => new Date().toISOString(),
): Promise<number> {
  const existing = await store.listImageToolParsers();
  const byImage = new Map(existing.map((entry) => [entry.image, entry]));
  const wantedImages = new Set(pinned.map((entry) => entry.image));
  let changes = 0;

  for (const spec of pinned) {
    const stored = byImage.get(spec.image);
    if (!stored || (stored.source === 'pinned' && (stored.appType !== spec.appType || !sameParsers(stored.parsers, spec.parsers)))) {
      await store.saveImageToolParsers({
        image: spec.image,
        appType: spec.appType,
        parsers: [...spec.parsers],
        source: 'pinned',
        discoveredAt: now(),
      });
      changes += 1;
    }
  }

  for (const stored of existing) {
    if (stored.source === 'pinned' && !wantedImages.has(stored.image)) {
      await store.deleteImageToolParsers(stored.image);
      changes += 1;
    }
  }

  return changes;
}
