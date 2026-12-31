import { fileURLToPath } from 'node:url';
import { build, stop } from 'esbuild';

const FRONTEND = fileURLToPath(new URL('../../apps/frontend/', import.meta.url));

export async function drawnBy(contents: string): Promise<{ script: string; styles: string }> {
  const built = await build({
    stdin: { contents, loader: 'tsx', resolveDir: FRONTEND },
    bundle: true,
    write: false,
    outdir: 'drawn',
    format: 'iife',
    jsx: 'automatic',
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  });
  await stop();
  const of = (extension: string): string => built.outputFiles.find((file) => file.path.endsWith(extension))?.text ?? '';
  return { script: of('.js'), styles: of('.css') };
}
