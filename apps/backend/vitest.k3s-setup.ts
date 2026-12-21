import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { clusterWide, namespacesOf, volumesOf } from './src/infrastructure/testing/cluster-wide.js';
import { namedSetup } from '@koala/environments/testing';
import { watchK3sEnd } from './src/infrastructure/testing/k3s-ending.js';
import { sharedK3s } from './src/infrastructure/testing/real-k3s.js';
import type {} from './src/infrastructure/testing/test-namespaces.js';

export default namedSetup('k3s, shared by the layer', async (project: TestProject): Promise<() => Promise<void>> => {
  const k3s = await sharedK3s(project.name);
  const end = watchK3sEnd(k3s.place, k3s.admin);
  const adminFile = join(k3s.folder, 'admin.yaml');
  const namespaces = await namespacesOf(adminFile);
  const volumes = await volumesOf(adminFile);
  project.provide('k3s', { admin: k3s.admin, account: k3s.account, place: k3s.place });
  project.provide('k3sClusterWide', { adminFile, baseline: await clusterWide(adminFile) });
  return async () => {
    const left = (await namespacesOf(adminFile)).filter((name) => !namespaces.includes(name));
    const kept = (await volumesOf(adminFile)).filter((name) => !volumes.includes(name));
    end.stop();
    await k3s.remove();
    if (left.length) {
      console.error(`the integration tier left namespaces on its shared k3s: ${left.join(', ')}. A test removes every namespace it makes.`);
      process.exitCode = 1;
    }
    if (kept.length) {
      console.error(`the integration tier left persistent volumes on its shared k3s: ${kept.join(', ')}. A test waits for the volumes its namespaces held to be released (testNamespaces does).`);
      process.exitCode = 1;
    }
  };
});
