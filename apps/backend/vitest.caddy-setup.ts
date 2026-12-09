import type { TestProject } from 'vitest/node';
import { startCaddy } from '../../tests/lib/real-caddy.js';
import { namedSetup } from '@koala/environments/testing';

export default namedSetup('Caddy, shared by the layer', async (project: TestProject): Promise<() => Promise<void>> => {
  const caddy = await startCaddy();
  project.provide('caddy', caddy.places);
  return () => caddy.stop();
});
