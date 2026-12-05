import assert from 'node:assert/strict';
import { devKubectl } from './dev-stack.js';

export async function tabbyTokens(namespace: string): Promise<number> {
  const deployments = JSON.parse(await devKubectl(namespace, 'get', 'deployments', '-o', 'json')) as { items: { metadata: { name: string } }[] };
  const [server] = deployments.items;
  assert.ok(server, `no TabbyAPI deployment in ${namespace}`);
  const logs = await devKubectl(namespace, 'logs', `deployment/${server.metadata.name}`, '--all-containers');
  return [...logs.matchAll(/(\d+) tokens generated/g)].reduce((sum, found) => sum + Number(found[1]), 0);
}
