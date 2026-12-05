import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ODOO_CHECK_SCRIPT } from './odoo-check.js';

const checked = (...args: string[]): { code: number | null; stderr: string; stdout: string } => {
  const script = join(mkdtempSync(join(tmpdir(), 'odoo-check-')), 'odoo-check');
  writeFileSync(script, ODOO_CHECK_SCRIPT);
  const ran = spawnSync('sh', [script, ...args], { encoding: 'utf8' });
  return { code: ran.status, stderr: ran.stderr.trim(), stdout: ran.stdout.trim() };
};

describe('odoo-check', () => {
  it('refuses a module given as its folder, naming the command that checks it', () => {
    expect(checked('addons/shop_customizations')).toEqual({
      code: 2,
      stdout: '',
      stderr: 'odoo-check takes module names, not their folders: run odoo-check shop_customizations addons',
    });
  });

  it('names every module of a list given as folders, and the addons folder it was given', () => {
    expect(checked('addons/shop_customizations/,addons/koala_probe', 'extra')).toMatchObject({
      code: 2,
      stderr: 'odoo-check takes module names, not their folders: run odoo-check shop_customizations,koala_probe extra',
    });
  });
});
