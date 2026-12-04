import type { TestProject } from 'vitest/node';
import { startMesh } from './src/infrastructure/testing/real-mesh.js';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const mesh = await startMesh();
  project.provide('mesh', mesh.places);
  return () => mesh.stop();
}
