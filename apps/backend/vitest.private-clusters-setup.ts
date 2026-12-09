import type { TestProject } from 'vitest/node';
import { makePrivateCluster, privateClustersOf, type PrivateCluster } from './src/infrastructure/testing/private-cluster.js';
import { namedSetup } from '@koala/environments/testing';

export default namedSetup('the layer\'s private clusters, made side by side', async (project: TestProject): Promise<() => Promise<void>> => {
  const shared = project.getProvidedContext().k3s;
  const made: PrivateCluster[] = [];
  const { testFiles } = await project.globTestFiles();
  const settled = await Promise.allSettled(privateClustersOf(testFiles).map(async (name) => {
    const cluster = await makePrivateCluster(name, shared);
    made.push(cluster);
    return [name, cluster] as const;
  }));
  const remove = async (): Promise<void> => { for (const cluster of made) await cluster.stop(); };
  const failed = settled.flatMap((one) => (one.status === 'rejected' ? [one.reason instanceof Error ? one.reason.message : String(one.reason)] : []));
  if (failed.length > 0) {
    await remove();
    throw new Error(`the layer's private clusters could not all be made:\n${failed.join('\n')}`);
  }
  project.provide('privateClusters', Object.fromEntries(settled.flatMap((one) => (one.status === 'fulfilled' ? [[one.value[0], (({ stop: _stop, kubectl: _kubectl, cluster: _cluster, ending: _ending, ...made }) => made)(one.value[1])]] : []))));
  return remove;
});
