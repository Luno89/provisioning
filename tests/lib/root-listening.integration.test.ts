import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnScript } from '../coupling/shell-trace.js';
import { executable, scratchFolders } from './script-folders.js';

const LISTENING = new URL('../../scripts/root-node/listening.sh', import.meta.url).pathname;
const MESH_IP = '100.64.0.1';
const scratch = scratchFolders();

function checked(listening: Record<string, string[]>) {
  const dir = scratch('root-listening-');
  executable(join(dir, 'ss'), [
    '#!/usr/bin/env bash',
    'case "$*" in',
    ...Object.entries(listening).map(([port, addresses]) => `  *":${port} )"*) printf '%s\\n' ${addresses.map((address) => `"LISTEN 0 4096 ${address} 0.0.0.0:*"`).join(' ')} ;;`),
    'esac',
    '',
  ].join('\n'));
  const wrapper = join(dir, 'check.sh');
  executable(wrapper, `#!/usr/bin/env bash\nset -euo pipefail\n. "${LISTENING}"\nlistens_privately "$1"\n`);
  return spawnScript(wrapper, [MESH_IP], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
}

describe('what root listens on beyond loopback', () => {
  it('passes root\'s services on loopback and the registry machines read on the mesh address alone', () => {
    const ran = checked({ 7233: ['127.0.0.1:7233'], 5000: ['127.0.0.1:5000'], 27017: ['127.0.0.1:27017'], 5001: [`${MESH_IP}:5001`] });
    expect(ran.status, ran.stderr).toBe(0);
  });

  it.each([['7233', '0.0.0.0:7233'], ['5000', '0.0.0.0:5000'], ['5000', '203.0.113.7:5000'], ['27017', '[::]:27017']])('fails, naming port %s, when it listens on %s', (port, address) => {
    const ran = checked({ [port]: ['127.0.0.1:' + port, address] });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain(`port ${port} is listening beyond 127.0.0.1`);
  });

  it('fails when the registry machines read listens beyond root\'s mesh address', () => {
    const ran = checked({ 5001: [`${MESH_IP}:5001`, '0.0.0.0:5001'] });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain(`port 5001 is listening beyond root's mesh address ${MESH_IP}`);
  });
});
