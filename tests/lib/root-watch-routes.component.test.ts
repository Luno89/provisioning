import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { instanceRouteFiles } from '../../apps/backend/src/instances/lib/instance-routes.js';
import { excerptEnv } from '../coupling/shell-trace.js';

const WATCH = new URL('../../scripts/root-node/root-watch.sh', import.meta.url).pathname;
const routes = instanceRouteFiles({ name: 'ann', meshIp: '100.64.0.7', nested: true, groups: ['the-shop'] }, 'koala.example');

function told(handles: string, site: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'koala-routes-'));
  const caddy = join(repo, 'apps/backend/data/caddy');
  for (const [folder, text] of [['instances', handles], ['instance-sites', site]] as const) {
    mkdirSync(join(caddy, folder), { recursive: true });
    writeFileSync(join(caddy, folder, 'ann.caddy'), text);
  }
  return execFileSync('bash', ['-c', `. "${WATCH}"; caddy_routes`], { env: { ...process.env, ...excerptEnv(), REPO_DIR: repo },encoding: 'utf8' });
}

describe('root\'s watch, reading the routes root\'s backend writes for Caddy', () => {
  it('knows every line the backend writes, for a Koala with nested addresses and groups', () => {
    expect(told(routes.handles, routes.site!)).toBe('');
  });

  it('names the file in which a route goes anywhere but a machine on the mesh', () => {
    expect(told(routes.handles.replace('100.64.0.7:30320', '203.0.113.9:443'), routes.site!)).toMatch(/^caddy\tapps\/backend\/data\/caddy\/instances\/ann\.caddy\t[0-9a-f]{64}\t\n$/);
  });
});
