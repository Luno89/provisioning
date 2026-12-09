import type { TestProject } from 'vitest/node';
import { startMinio } from './src/files/testing/real-minio.js';
import { namedSetup } from '@koala/environments/testing';

export default namedSetup('MinIO, shared by the layer', async (project: TestProject): Promise<() => Promise<void>> => {
  const minio = await startMinio();
  project.provide('minio', minio.settings);
  return () => minio.stop();
});
