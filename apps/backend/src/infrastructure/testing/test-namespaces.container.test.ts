import { describe, expect, inject, it } from 'vitest';
import { runStamp } from '@koala/environments';
import { clusterAccessOfKubeconfig } from '../services/ClusterAccess.js';
import { testNamespaces, wipeFileNamespaces } from './test-namespaces.js';

const k3s = inject('k3s');
const { admin } = k3s;
const { access, target } = clusterAccessOfKubeconfig(admin, 'test-namespaces');
const present = async (): Promise<string[]> => (JSON.parse(await access.kubectl(target, ['get', 'namespaces', '-o', 'json'])) as { items: { metadata: { name: string } }[] }).items.map((item) => item.metadata.name);

describe('a test file\'s namespaces on the run\'s shared k3s', () => {
  it('are named with the run\'s stamp and the file\'s, and each set removes only its own', async () => {
    const one = testNamespaces(k3s);
    const other = testNamespaces(k3s);
    const mine = one.name('stamped');
    const theirs = other.name('stamped');
    expect(mine).toMatch(new RegExp(`^${runStamp(process.env)}-[0-9a-f]{10}[0-9a-z]+-stamped$`));
    expect(mine.slice(0, 16)).toBe(theirs.slice(0, 16));
    expect(mine).not.toBe(theirs);
    for (const name of [mine, theirs]) await access.kubectl(target, ['create', 'namespace', name]);
    await one.removeAll();
    expect(await present()).not.toContain(mine);
    expect(await present()).toContain(theirs);
    await other.removeAll();
    expect(await present()).not.toContain(theirs);
  });

  it('are all removed by the file\'s own wipe, which the layer runs after each file, even those a test left', async () => {
    const left = testNamespaces(k3s).name('left');
    await access.kubectl(target, ['create', 'namespace', left]);
    await wipeFileNamespaces();
    expect(await present()).not.toContain(left);
  });
});
