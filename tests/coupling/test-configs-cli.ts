import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './artifacts.js';
import { configOf, configuredBy, type Configured, type VitestTest } from './test-configs.js';
import { WORKSPACES } from './workspaces.js';

const configured: Configured[] = [];
for (const { folder } of WORKSPACES) {
  const loaded = await import(pathToFileURL(join(ROOT, configOf(folder))).href) as { default: { test?: VitestTest } };
  configured.push(...configuredBy(ROOT, folder, loaded.default.test ?? {}));
}
process.stdout.write(JSON.stringify(configured));
