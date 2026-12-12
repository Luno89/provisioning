import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const coupling = (file: string): string => fileURLToPath(new URL(`../${file}`, import.meta.url));

export default defineConfig({
  test: { include: ['src/*.test.ts'], globalSetup: ['./container-setup.ts'], setupFiles: [coupling('vitest-setup.ts')], reporters: ['default', coupling('proof-reporter.ts')] },
});
