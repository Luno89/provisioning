// Bundle the CLI to one file the way the machine's bundle is (bundle-machine.mjs):
// a single self-contained esbuild output with a shebang, so `koala` is one
// executable file with no node_modules beside it. The signed-release packaging
// (checksum, publish) happens in the release pipeline; this just produces the
// runnable file and points the package's `bin` at it.
import { build } from 'esbuild';
import { chmod, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const out = path.join(app, 'dist');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  absWorkingDir: app,
  entryPoints: [path.join(app, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(out, 'koala.mjs'),
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});
await chmod(path.join(out, 'koala.mjs'), 0o755);
console.log(path.join(out, 'koala.mjs'));
