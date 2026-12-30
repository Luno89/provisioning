import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { REPORTERS, timeLimits } from '../projects.js';

const guard = (name: string): string => fileURLToPath(new URL(`../${name}-guard.ts`, import.meta.url));

export default defineConfig({
  test: {
    reporters: REPORTERS,
    projects: [
      { extends: true, test: { name: 'unit', ...timeLimits('unit'), include: ['*.unit.fixture.ts'], setupFiles: [guard('unit')] } },
      { extends: true, test: { name: 'component', ...timeLimits('component'), include: ['*.component.fixture.ts', 'promisifies-exec-file.fixture.ts'], setupFiles: [guard('component')] } },
      { extends: true, test: { name: 'container', ...timeLimits('container'), include: ['*.container.fixture.ts'], setupFiles: [guard('container')] } },
      { extends: true, test: { name: 'integration', ...timeLimits('integration'), include: ['*.dependency.fixture.ts', 'promisifies-exec-file.fixture.ts'], setupFiles: [fileURLToPath(new URL('../own-dependencies.ts', import.meta.url))] } },
      { extends: true, test: { name: 'dependency', ...timeLimits('dependency'), include: ['*.computer.fixture.ts'], setupFiles: [fileURLToPath(new URL('../own-computer.ts', import.meta.url))] } },
    ],
  },
});
