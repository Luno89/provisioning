import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { KOALA_INSTALL_CHANGED } from '@koala/engine-core/koala-install';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { InstanceRecord } from '../lib/instances.js';
import { adminEdge } from '../services/InstanceAddresses.js';
import { edgeOf, presenceAtRoot } from './instances.js';
import { edgeSettingsFrom } from '../lib/edge-settings.js';

const edgeFrom = (env: Record<string, string>) => edgeOf(edgeSettingsFrom(env), () => undefined);

const SETTINGS = { EDGE_ADMIN_URL: 'http://localhost:2019', EDGE_CADDYFILE: '/etc/edge/Caddyfile', EDGE_SITES: '/data/caddy/apps' };

describe('a Koala root loses sight of', () => {
  it('shows as away on its owner\'s open pages at once and is mailed to its owner once it has been gone past the limit, and to no one else', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const store = memoryDatabase().instances;
    const anns: InstanceRecord = { id: 'inst-ann', ownerId: 'ann', url: 'https://ann.example', createdAt: 't', updatedAt: 't', status: 'ready', name: 'ann' };
    await store.saveInstance(anns);
    await store.saveInstance({ ...anns, id: 'inst-bo', ownerId: 'bo', name: 'bo' });
    const mailed: unknown[] = [];
    const shown: unknown[] = [];
    const presence = presenceAtRoot(
      { to: (room) => ({ emit: (event) => shown.push([room, event]) }) },
      store,
      { toOwner: async (ownerId, message) => { mailed.push([ownerId, message.subject]); } },
      300_000,
    );
    onTestFinished(() => presence.stop());

    await presence.arrived(anns, 'connection');
    shown.length = 0;
    await presence.left(anns.id, 'connection');
    expect(shown).toEqual([['user:ann', KOALA_INSTALL_CHANGED]]);
    expect(mailed).toEqual([]);

    await vi.advanceTimersByTimeAsync(301_000);
    expect(mailed).toEqual([['ann', 'Your instance ann (inst-ann) has not answered for 5 minutes']]);
  });
});

describe('the edge an instance runs beside its backend', () => {
  it('is read from the settings the chart gives every instance, its local port only where it has one and its name only with a domain', () => {
    expect(edgeFrom({ ...SETTINGS, EDGE_LOCAL_PORT: '8000' })).toMatchObject({ name: undefined, localPort: 8000, sites: '/data/caddy/apps' });
    expect(edgeFrom({ ...SETTINGS, INGRESS_DOMAIN: 'koala.dev', INSTANCE_NAME: 'luno' })).toMatchObject({ name: 'luno', localPort: undefined });
  });

  it('is none when none of its settings are given, and stops the backend when only some are, or they make no sense', () => {
    expect(edgeFrom({})).toBeUndefined();
    expect(() => edgeFrom({ EDGE_ADMIN_URL: 'http://localhost:2019' })).toThrow('EDGE_CADDYFILE, EDGE_SITES are not set');
    expect(() => edgeFrom({ ...SETTINGS, EDGE_LOCAL_PORT: 'eight' })).toThrow('EDGE_LOCAL_PORT is not a port: eight');
    expect(() => edgeFrom({ ...SETTINGS, INGRESS_DOMAIN: 'koala.dev' })).toThrow('INGRESS_DOMAIN is set without INSTANCE_NAME');
  });

  it('loads its whole Caddyfile through its admin API, and says what it refused', async () => {
    const caddyfile = join(mkdtempSync(join(tmpdir(), 'koala-edge-')), 'Caddyfile');
    writeFileSync(caddyfile, 'import /data/caddy/apps/*.caddy\n');
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status: 200 })).mockResolvedValueOnce(new Response('adapting config: unknown directive', { status: 400 }));
    const edge = adminEdge({ name: 'luno', localPort: 8000, sites: '/data/caddy/apps', adminUrl: 'http://localhost:2019', caddyfile }, () => undefined, fetchImpl);
    await edge.reload();
    expect(fetchImpl).toHaveBeenCalledWith('http://localhost:2019/load', { method: 'POST', headers: { 'content-type': 'text/caddyfile' }, body: 'import /data/caddy/apps/*.caddy\n' });
    await expect(edge.reload()).rejects.toThrow('the edge refused its config (400): adapting config: unknown directive');
    expect(edge.nestedReady()).toBe(false);
  });
});
