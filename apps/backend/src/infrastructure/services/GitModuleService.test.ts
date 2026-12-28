import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { GitModuleService } from './GitModuleService.js';

describe('the modules offered for an app', () => {
  it('are none for Immich, which takes no modules', async () => {
    expect(await new GitModuleService(memoryDatabase()).listAvailableModules('immich')).toEqual([]);
  });
});
