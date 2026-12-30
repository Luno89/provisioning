import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { nodeRunner } from '../../platform/index.js';
import { CONTACTS_NOBODY } from 'cdktf-infra/contacts-nobody';

const BINDINGS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../scripts/root-node/cdktf-bindings.sh');

describe('the settings that keep Terraform and CDKTF from contacting anyone', () => {
  it('are the same ones in the shell scripts that run CDKTF as in the backend', async () => {
    const said = await nodeRunner.run({
      command: 'bash',
      args: ['-c', '. "$1" && contacts_nobody && shift && for name in "$@"; do printf "%s=%s\\n" "$name" "$(printenv "$name")"; done', 'bash', BINDINGS, ...Object.keys(CONTACTS_NOBODY)],
    });
    expect(said.code, said.stderr).toBe(0);
    expect(said.stdout.trim().split('\n')).toEqual(Object.entries(CONTACTS_NOBODY).map(([name, value]) => `${name}=${value}`));
  });
});
