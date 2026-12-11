import type { TestProject } from 'vitest/node';
import { startMesh } from './src/infrastructure/testing/real-mesh.js';
import { namedSetup } from '@koala/environments/testing';

export default namedSetup('the mesh, shared by the layer', async (project: TestProject): Promise<() => Promise<void>> => {
  const mesh = await startMesh();
  project.provide('mesh', mesh.places);
  return () => mesh.stop();
});
