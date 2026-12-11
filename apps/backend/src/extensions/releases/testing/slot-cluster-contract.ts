import { describe, expect, it } from 'vitest';
import { helmSets, NOTHING_INSTALLED } from '../../../releases/lib/odoo-release.js';
import type { ReleaseSource, ReleaseTarget } from '../../../releases/lib/release-run.js';
import type { SlotCluster } from '../slot-cluster.js';

export interface SlotClusterWorld {
  cluster: SlotCluster;
  target: ReleaseTarget;
  source: ReleaseSource;
}

const sets = (state: Parameters<typeof helmSets>[0]['state'], previewHost?: string) =>
  helmSets({ repository: 'reg/bo/shop', state, host: 'shop.apps.local', signIn: 'c1', previewHost });

export function slotClusterContract(make: () => Promise<SlotClusterWorld>): void {
  describe('which slot is live, and which build each holds, as the cluster says', () => {
    it('says nothing is installed before the first release', async () => {
      const { cluster, target } = await make();
      expect(await cluster.state(target)).toEqual(NOTHING_INSTALLED);
    });

    it('reads back the live slot, each slot\'s build and the preview address the release was applied with', async () => {
      const { cluster, target, source } = await make();
      await cluster.apply(target, source, sets({ installed: true, live: 'b', tags: { a: 'one', b: 'two' } }, 'shop-preview.apps.local'));
      expect(await cluster.state(target)).toEqual({ installed: true, live: 'b', tags: { a: 'one', b: 'two' }, previewHost: 'shop-preview.apps.local' });
    });

    it('keeps only what the latest apply says, so a cleared slot and a gone preview read back as gone', async () => {
      const { cluster, target, source } = await make();
      await cluster.apply(target, source, sets({ installed: true, live: 'a', tags: { a: 'one', b: 'two' } }, 'shop-preview.apps.local'));
      await cluster.apply(target, source, sets({ installed: true, live: 'a', tags: { a: 'one', b: undefined } }));
      expect(await cluster.state(target)).toEqual({ installed: true, live: 'a', tags: { a: 'one', b: undefined } });
    });

    it('keeps a build tag that looks like a number as the tag it is', async () => {
      const { cluster, target, source } = await make();
      await cluster.apply(target, source, sets({ installed: true, live: 'a', tags: { a: '1234', b: undefined } }));
      expect((await cluster.state(target)).tags.a).toBe('1234');
    });
  });
}
