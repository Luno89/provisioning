import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { localKube } from '../../infrastructure/testing/cluster-access.js';
import { ODOO_CHART_FILES } from './odoo-chart-template.js';
import { CHART_DIR, helmSets, type SlotState } from './odoo-release.js';

interface Rendered { kind: string; metadata: { name: string }; spec?: { selector?: Record<string, string> }; data?: Record<string, string> }

async function rendered(state: SlotState, preview?: boolean): Promise<Rendered[]> {
  const chart = mkdtempSync(join(tmpdir(), 'koala-odoo-chart-'));
  for (const file of ODOO_CHART_FILES) {
    const local = join(chart, file.path.slice(CHART_DIR.length + 1));
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, file.content);
  }
  const text = await localKube.renderChart(['shop', chart, ...helmSets({ repository: 'reg/o/shop', state, signIn: 'c1', preview })]);
  return parseAllDocuments(text).map((doc) => doc.toJSON() as Rendered | null).filter((doc): doc is Rendered => doc !== null);
}

const slotOf = (docs: Rendered[], service: string): string | undefined =>
  docs.find((doc) => doc.kind === 'Service' && doc.metadata.name === service)?.spec?.selector?.['koala.dev/slot'];

const BOTH: SlotState = { installed: true, live: 'b', tags: { a: '1', b: '2' } };

describe('the Odoo chart as helm renders it', () => {
  it('names the Services Koala gives addresses to, the live one always reaching the live slot, and makes no route of its own', async () => {
    const docs = await rendered({ installed: true, live: 'a', tags: { a: '1', b: undefined } });
    expect(docs.find((doc) => doc.kind === 'ConfigMap' && doc.metadata.name === 'koala-web')?.data).toEqual({ service: 'shop-live', port: '8069', 'preview-service': 'shop-preview' });
    expect(slotOf(docs, 'shop-live')).toBe('a');
    expect(slotOf(docs, 'shop-preview')).toBeUndefined();
    expect(docs.filter((doc) => doc.kind === 'Ingress')).toEqual([]);
  });

  it('has a preview Service on the idle slot only while a preview waits in it', async () => {
    const waiting = await rendered(BOTH, true);
    expect(slotOf(waiting, 'shop-live')).toBe('b');
    expect(slotOf(waiting, 'shop-preview')).toBe('a');
    expect(slotOf(await rendered(BOTH), 'shop-preview')).toBeUndefined();
    expect(slotOf(await rendered({ ...BOTH, tags: { a: undefined, b: '2' } }, true), 'shop-preview')).toBeUndefined();
  });
});
