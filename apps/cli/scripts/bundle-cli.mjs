import { build } from 'esbuild';
import { chmod } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = path.join(path.resolve(process.argv[2] ?? path.join(app, 'dist')), 'koala.mjs');

await build({
  absWorkingDir: app,
  entryPoints: [path.join(app, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: bundle,
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __koalaRequire } from 'module'; const require = __koalaRequire(import.meta.url);" },
  logLevel: 'warning',
});
await chmod(bundle, 0o755);
console.log(bundle);
