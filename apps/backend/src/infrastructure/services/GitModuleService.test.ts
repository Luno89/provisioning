import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withScratch } from '@koala/engine-core/files';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { GitModuleService } from './GitModuleService.js';

describe('the modules offered for an app', () => {
  it('are none for Immich, which takes no modules', async () => {
    expect(await new GitModuleService(memoryDatabase()).listAvailableModules('immich')).toEqual([]);
  });

  it('are the ones in the app\'s own folder, as their manifests say, leaving out a folder with none', async () => {
    await withScratch('modules-', async (root) => {
      const folder = join(root, 'odoo-custom-modules');
      mkdirSync(join(folder, 'scales'), { recursive: true });
      mkdirSync(join(folder, 'notes'));
      writeFileSync(join(folder, 'scales', '__manifest__.py'), "{'name': 'Shop scales', 'summary': 'Weighs', 'author': 'Bo', 'version': '2.0', 'depends': ['sale']}");
      expect(await new GitModuleService(memoryDatabase(), root).listAvailableModules('Odoo')).toEqual([
        { id: 'scales', name: 'Shop scales', summary: 'Weighs', description: '', author: 'Bo', version: '2.0', depends: ['sale'] },
      ]);
    });
  });
});
