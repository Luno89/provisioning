import type { TestProject } from 'vitest/node';
import { startCaddy } from '../../tests/lib/real-caddy.js';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const caddy = await startCaddy();
  project.provide('caddy', caddy.places);
  return () => caddy.stop();
}
